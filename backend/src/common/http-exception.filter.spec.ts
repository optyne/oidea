import { BadRequestException, Controller, Get, INestApplication, Logger, Post, Body } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { json } from 'express';
import type { AddressInfo } from 'node:net';
import { AllExceptionsFilter } from './http-exception.filter';
import { apiError } from './api-error';

@Controller()
class ThrowingController {
  @Get('crash')
  crash() {
    throw new Error('Invalid `prisma.user.findUnique()` invocation in /srv/app/src/users.ts\nconnect postgres://db');
  }

  @Get('weird')
  weird() {
    throw 'just a string';
  }

  @Get('known')
  known() {
    throw apiError(409, 'channel_name_taken', '已經有同名的頻道');
  }

  @Get('bad')
  bad() {
    throw new BadRequestException(['name must be a string']);
  }

  @Post('echo')
  echo(@Body() body: unknown) {
    return body;
  }
}

describe('AllExceptionsFilter', () => {
  let app: INestApplication;
  let base: string;
  let logged: jest.SpyInstance;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [ThrowingController] }).compile();
    app = mod.createNestApplication({ bodyParser: false });
    app.use(json({ limit: '1kb' }));
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());
  afterAll(() => app.close());

  const get = async (path: string) => {
    const res = await fetch(base + path);
    return { status: res.status, text: await res.text() };
  };

  it('unexpected errors: the client gets a generic message, the log keeps the detail', async () => {
    const res = await get('/crash');
    expect(res.status).toBe(500);
    expect(JSON.parse(res.text).message).toBe('伺服器內部錯誤');
    expect(res.text).not.toMatch(/prisma|users\.ts|postgres:/);
    expect(JSON.stringify(logged.mock.calls)).toContain('prisma.user.findUnique');
  });

  it('something that is not even an Error is still a clean 500', async () => {
    const res = await get('/weird');
    expect(res.status).toBe(500);
    expect(JSON.parse(res.text).message).toBe('伺服器內部錯誤');
  });

  it('deliberate errors pass through with their code', async () => {
    const res = await get('/known');
    expect(res.status).toBe(409);
    expect(JSON.parse(res.text)).toMatchObject({ statusCode: 409, code: 'channel_name_taken', message: '已經有同名的頻道' });
    expect(JSON.parse((await get('/bad')).text)).toMatchObject({ statusCode: 400, message: ['name must be a string'] });
  });

  // These come from express' body parser, before Nest: plain errors with a status on them.
  it('a body that is too large or not JSON is the caller’s fault, not a 500', async () => {
    const post = (body: string) =>
      fetch(`${base}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const large = await post(JSON.stringify({ x: 'y'.repeat(5000) }));
    expect(large.status).toBe(413);
    expect((await large.json()).message).toBe('內容太大');
    // Nest maps the parser's SyntaxError to a 400 by itself; only the status matters here.
    expect((await post('{"x":')).status).toBe(400);
    expect(logged).not.toHaveBeenCalled();
    expect(await (await post('{"x":1}')).json()).toEqual({ x: 1 });
  });
});
