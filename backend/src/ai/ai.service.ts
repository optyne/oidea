import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../common/prisma.service';
import { RedisService } from '../common/redis.service';
import { MAX_CONTENT_LENGTH } from '../messages/message-draft';
import { MessageWriterService } from '../messages/message-writer.service';

/**
 * Oidea AI assistant — chat 中 @ai 會觸發。
 *
 * 架構：
 *   1. `onModuleInit` 建立 / 取回 bot user（username='ai'、password 無法使用）
 *   2. `MessagesService.create` 掛勾 → `handleAiMention` 檢 token 中 `@ai`
 *      → 非同步呼叫 Claude → 以 bot 身份 post 新訊息到同 channel + 廣播 socket
 *   3. Prompt caching 啟用於 system prompt（前置固定）
 *   4. 單使用者單小時最多 AI_RATE_LIMIT_PER_HOUR 次（Redis INCR + EXPIRE）
 */
@Injectable()
export class AiService implements OnModuleInit {
  private readonly logger = new Logger(AiService.name);
  private readonly enabled: boolean;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly rateLimit: number;
  private readonly mentionRegex = /(?:^|[^A-Za-z0-9_])@ai(?:$|[^A-Za-z0-9_])/i;
  private readonly systemPrompt: string;

  private ready = false;
  private apiKey = '';
  private botUserId: string | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly writer: MessageWriterService,
  ) {
    this.enabled = this.config.get<string>('AI_ENABLED', 'true') !== 'false';
    this.model = this.config.get<string>('AI_MODEL', '');
    this.baseUrl = (this.config.get<string>('AI_BASE_URL', '') || '').replace(/\/+$/, '');
    this.rateLimit = parseInt(this.config.get<string>('AI_RATE_LIMIT_PER_HOUR', '10'), 10);
    this.systemPrompt = [
      '你是 Oidea 協作平台內建的 AI 助手（用戶名 @ai）。',
      '使用繁體中文回覆。保持簡潔、直接、有幫助，回答長度與問題複雜度匹配。',
      '',
      '能力：回答技術問題、幫忙寫 / 改 code、整理 / 摘要討論、翻譯、產生範例。',
      '限制：只看當前 channel 最近幾則訊息作為 context；沒有網路瀏覽、沒有跨 channel 讀取、不能改檔案或 DB。',
      '',
      '規範：',
      '- 用 Markdown（code block 請用 fenced ``` + 語言 tag）。',
      '- 不要假裝查過資料庫或網站 —— 只憑 context 與自身訓練知識。',
      '- 你看不到發問者的真實身份（只有 displayName），不要外推個資。',
      '- 若被 @ai 標記但訊息本身跟問題無關（只是 FYI），回一句「收到」或直接不回話。',
    ].join('\n');
  }

  async onModuleInit() {
    if (!this.enabled) {
      this.logger.log('AI assistant disabled (AI_ENABLED=false)');
      return;
    }
    this.apiKey = this.config.get<string>('AI_API_KEY', '');
    if (!this.baseUrl || !this.model) {
      this.logger.warn('AI_BASE_URL / AI_MODEL 未設定；AI 功能停用');
      return;
    }
    this.ready = true;
    this.botUserId = await this.ensureBotUser();
    this.logger.log(`AI assistant ready (endpoint=${this.baseUrl}, model=${this.model}, botUserId=${this.botUserId})`);
  }

  /** Messages pipeline 呼叫此方法；不會丟例外，內部自己 log。 */
  async handleAiMention(params: {
    messageId: string;
    channelId: string;
    /** 觸發的訊息是討論串裡的回覆時，那個討論串的主訊息；AI 也回在同一個討論串裡。 */
    parentId?: string | null;
    content: string | null | undefined;
    actorId: string;
  }) {
    if (!this.ready || !this.botUserId) return;
    if (!params.content) return;
    if (!this.mentionRegex.test(params.content)) return;
    if (params.actorId === this.botUserId) return; // 防自回
    const parentId = params.parentId ?? null;

    // Rate-limit per actor per hour（單 key 放 Redis，INCR + EXPIRE）
    const rlKey = `ai:rl:${params.actorId}:${new Date().toISOString().slice(0, 13)}`; // yyyy-mm-ddThh
    try {
      const redis = this.redis.getClient();
      const count = await redis.incr(rlKey);
      if (count === 1) await redis.expire(rlKey, 3700);
      if (count > this.rateLimit) {
        await this.postBotMessage(
          params.channelId,
          `⚠️ 你這小時已經 @ai ${this.rateLimit} 次了，先休息一下再問吧～`,
          parentId,
        );
        return;
      }
    } catch (err) {
      // Redis 掛了不擋功能，只 log
      this.logger.warn(`AI rate-limit check failed: ${(err as Error).message}`);
    }

    try {
      const reply = await this.generateReply(params.channelId, parentId);
      await this.postBotMessage(params.channelId, reply, parentId);
    } catch (err) {
      this.logger.error(`AI reply failed: ${(err as Error).message}`);
      await this.postBotMessage(
        params.channelId,
        `⚠️ 抱歉，我回覆失敗了。（${(err as Error).message.slice(0, 120)}）`,
        parentId,
      ).catch(() => {});
    }
  }

  // ─────────────────────────────────────────

  private async ensureBotUser(): Promise<string> {
    const existing = await this.prisma.user.findUnique({ where: { username: 'ai' } });
    if (existing) return existing.id;

    // 產一個 bcrypt 鎖死的密碼 hash（沒有對應明文，bot 絕無法從 /auth/login 登入）
    const unusablePw = await bcrypt.hash(randomBytes(64).toString('hex'), 10);
    const bot = await this.prisma.user.create({
      data: {
        email: 'ai@oidea.system',
        username: 'ai',
        displayName: 'Oidea AI',
        passwordHash: unusablePw,
        avatarUrl: null,
      },
    });
    this.logger.log(`Seeded bot user ${bot.id}`);
    return bot.id;
  }

  private async generateReply(channelId: string, parentId: string | null): Promise<string> {
    // 撈最近 10 則訊息（含觸發訊息）當 context；依時間升序。
    // 在討論串裡問的，context 就是那個討論串：主訊息加上最近的回覆，不是頻道的主訊息。
    const include = { sender: { select: { id: true, displayName: true, username: true } } };
    const recent = await this.prisma.message.findMany({
      where: { channelId, deletedAt: null, parentId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: parentId ? 9 : 10,
      include,
    });
    const ordered = recent.reverse();
    if (parentId) {
      const parent = await this.prisma.message.findFirst({ where: { id: parentId, channelId, deletedAt: null }, include });
      if (parent) ordered.unshift(parent);
    }

    const messages = AiService.buildChatMessages(ordered, this.botUserId!);

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 4096,
        messages: [{ role: 'system', content: this.systemPrompt }, ...messages],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      throw new Error(`AI endpoint ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const data: any = await res.json();
    const text = (data?.choices?.[0]?.message?.content ?? '').trim();
    return text || '（抱歉，我沒有想到要說什麼。）';
  }

  static buildChatMessages(
    ordered: Array<{ senderId: string; content: string | null; sender?: { displayName: string } | null }>,
    botUserId: string,
  ): Array<{ role: 'user' | 'assistant'; content: string }> {
    const messages = ordered.map((m) => {
      const isBot = m.senderId === botUserId;
      const author = m.sender?.displayName ?? 'user';
      const text = m.content ?? '';
      return {
        role: (isBot ? 'assistant' : 'user') as 'user' | 'assistant',
        content: isBot ? text : `${author}: ${text}`,
      };
    });
    if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
      messages.push({ role: 'user', content: '（上面是最新對話；請回應最後一則 @ai 的訊息）' });
    }
    return messages;
  }

  private async postBotMessage(channelId: string, content: string, parentId: string | null = null) {
    if (!this.botUserId) return;

    // 模型的回答可能超過一則訊息的上限；截短好過整則送不出去
    const text = Array.from(content).slice(0, MAX_CONTENT_LENGTH).join('');
    await this.writer.sendAsAssistant(this.botUserId, channelId, text, parentId);
  }
}
