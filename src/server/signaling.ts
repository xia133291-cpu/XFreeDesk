import * as crypto from 'crypto';
import * as dgram from 'dgram';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as nodemailer from 'nodemailer';
import * as QRCode from 'qrcode';
import { WebSocketServer, WebSocket } from 'ws';
import { createAuthDatabase } from './db';
import type { SignalingMessage } from '../shared/types';

interface RegisteredPeer {
  ws: WebSocket;
  deviceId: string;
  deviceName: string;
  platform: string;
  deviceModel?: string;
  allowControl: boolean;
  ip: string;
  connectedAt: number;
  isAlive: boolean;
}

export interface SignalingServerHandle {
  port: number;
  dbMode: 'mysql' | 'memory';
  close: () => Promise<void>;
}

function loadOrCreateTokenSecret(): string {
  if (process.env.TOKEN_SECRET) return process.env.TOKEN_SECRET;
  const secretPath = path.join(os.homedir(), '.xfreedesk_token_secret');
  try {
    if (fs.existsSync(secretPath)) {
      const s = fs.readFileSync(secretPath, 'utf-8').trim();
      if (s.length >= 32) return s;
    }
  } catch {
    // ignore
  }
  const fresh = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(secretPath, fresh, { mode: 0o600 });
  } catch {
    // ignore
  }
  return fresh;
}

const TOKEN_SECRET = loadOrCreateTokenSecret();

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(derived, 'hex'));
}

function signToken(userId: string): string {
  const payload = `${userId}.${Date.now()}`;
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifyToken(token: string, expectedUserId?: string): string | null {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [userId, ts, sig] = parts;
  if (expectedUserId && userId !== expectedUserId) return null;
  const payload = `${userId}.${ts}`;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('hex');
  if (sig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expectedSig, 'hex'))) return null;
  return userId;
}

function getClientIp(req: http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[0] : (xff || req.headers['x-real-ip'] || req.socket.remoteAddress || '');
  return String(raw).split(',')[0].trim().replace(/^::ffff:/, '') || 'unknown';
}

const ipGeoCache = new Map<string, string>();
function isPrivateIp(ip: string): boolean {
  return (
    !ip ||
    ip === 'unknown' ||
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}

async function resolveIpLocation(ip: string): Promise<string> {
  if (isPrivateIp(ip)) return '内网 / 本地';
  const cached = ipGeoCache.get(ip);
  if (cached) return cached;
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 1500);
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?lang=zh-CN&fields=status,country,regionName,city,isp`,
      { signal: ac.signal }
    );
    clearTimeout(t);
    const data = (await res.json()) as {
      status?: string;
      country?: string;
      regionName?: string;
      city?: string;
      isp?: string;
    };
    if (data.status === 'success') {
      const parts = [data.country, data.regionName, data.city].filter((x, i, arr) => x && arr.indexOf(x) === i);
      const loc = parts.join(' ') + (data.isp ? ` · ${data.isp}` : '');
      const finalLoc = loc.trim() || '未知地区';
      ipGeoCache.set(ip, finalLoc);
      return finalLoc;
    }
  } catch {
    // ignore timeout/network errors
  }
  return '未知地区';
}

function sendJson(ws: WebSocket | undefined, msg: SignalingMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function sendHttpJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(body));
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function normalizeId(id: string): string {
  return id.replace(/\s+/g, '').trim();
}

export async function startSignalingServer(port = 9420): Promise<SignalingServerHandle> {
  const db = await createAuthDatabase();
  const peers = new Map<string, RegisteredPeer>();

  const getEnvConfig = () => ({
    smtp: {
      host: process.env.SMTP_HOST || '',
      port: Number(process.env.SMTP_PORT || 465),
      user: process.env.SMTP_USER || '',
      pass: process.env.SMTP_PASS || '',
    },
    wechat: {
      appId: process.env.WX_APP_ID || '',
      appSecret: process.env.WX_APP_SECRET || '',
      redirectUri: process.env.WX_REDIRECT_URI || '',
    },
    sms: {
      webhookUrl: process.env.SMS_WEBHOOK_URL || '',
      apiKey: process.env.SMS_API_KEY || '',
    },
  });

  const isSmtpReady = () => {
    const c = getEnvConfig().smtp;
    return Boolean(c.host && c.user && c.pass);
  };
  const isWechatReady = () => {
    const c = getEnvConfig().wechat;
    return Boolean(c.appId && c.appSecret && c.redirectUri);
  };
  const isSmsReady = () => Boolean(getEnvConfig().sms.webhookUrl);
  const updatesDir = path.resolve(process.env.UPDATES_DIR || path.join(os.tmpdir(), 'xfreedesk-updates'));
  const readLatestUpdateVersion = (): string | null => {
    try {
      const ymlPath = path.join(updatesDir, 'latest.yml');
      if (!fs.existsSync(ymlPath)) return null;
      const content = fs.readFileSync(ymlPath, 'utf8');
      const match = content.match(/^version:\s*([^\s'"]+)/m);
      return match ? match[1].trim() : null;
    } catch {
      return null;
    }
  };

  return new Promise((resolve, reject) => {
    const httpServer = http.createServer(async (req, res) => {
      if (req.method === 'OPTIONS') {
        sendHttpJson(res, 204, {});
        return;
      }

      const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = urlObj.pathname;

      if (pathname === '/health') {
        const registeredUsers = await db.countUsers();
        sendHttpJson(res, 200, {
          status: 'ok',
          dbMode: db.mode,
          onlineDevices: peers.size,
          registeredUsers,
          providers: { smtp: isSmtpReady(), wechat: isWechatReady(), sms: isSmsReady() },
        });
        return;
      }

      if (pathname === '/api/releases' && req.method === 'GET') {
        const updatesDir = path.resolve(process.env.UPDATES_DIR || path.join(os.tmpdir(), 'xfreedesk-updates'));
        const version = readLatestUpdateVersion();
        const readInfo = (fileName: string) => {
          const p = path.join(updatesDir, fileName);
          if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return null;
          return {
            name: fileName,
            url: `/updates/${encodeURIComponent(fileName)}`,
            size: fs.statSync(p).size,
          };
        };

        let winInstaller = version ? readInfo(`XFreeDesk Setup ${version}.exe`) : null;
        let winPortable = version ? readInfo(`XFreeDesk ${version}.exe`) : null;
        let macDmg: { name: string; url: string; size: number } | null = null;
        if (fs.existsSync(updatesDir)) {
          const allFiles = fs.readdirSync(updatesDir);
          if (!winInstaller) {
            const foundSetup = allFiles.find((f) => /^XFreeDesk Setup .+\.exe$/i.test(f));
            if (foundSetup) winInstaller = readInfo(foundSetup);
          }
          if (!winPortable) {
            const foundPort = allFiles.find((f) => /^XFreeDesk \d.+\.exe$/i.test(f));
            if (foundPort) winPortable = readInfo(foundPort);
          }
          const foundDmg = allFiles.find((f) => /\.dmg$/i.test(f));
          if (foundDmg) macDmg = readInfo(foundDmg);
        }

        sendHttpJson(res, 200, {
          version,
          winInstaller,
          winPortable,
          macDmg,
          macVersion: version,
        });
        return;
      }

      const websiteRoutes: Record<string, { file: string; mime: string }> = {
        '/': { file: 'index.html', mime: 'text/html; charset=utf-8' },
        '/index.html': { file: 'index.html', mime: 'text/html; charset=utf-8' },
        '/admin': { file: 'admin.html', mime: 'text/html; charset=utf-8' },
        '/admin.html': { file: 'admin.html', mime: 'text/html; charset=utf-8' },
        '/website.css': { file: 'website.css', mime: 'text/css; charset=utf-8' },
        '/lucide.min.js': { file: 'lucide.min.js', mime: 'application/javascript; charset=utf-8' },
        '/freedesk-logo.svg': { file: 'freedesk-logo.svg', mime: 'image/svg+xml' },
      };
      const webAsset = websiteRoutes[pathname];
      if (webAsset && (req.method === 'GET' || req.method === 'HEAD')) {
        if (pathname === '/' && req.method === 'GET') {
          db.recordAccessLog({
            path: '/',
            ip: getClientIp(req),
            userAgent: String(req.headers['user-agent'] || ''),
            createdAt: Date.now(),
          }).catch(() => {});
        }
        const webDir = path.resolve(__dirname, '..', 'website');
        const assetPath = path.join(webDir, webAsset.file);
        if (fs.existsSync(assetPath) && fs.statSync(assetPath).isFile()) {
          const buf = fs.readFileSync(assetPath);
          res.writeHead(200, {
            'Content-Type': webAsset.mime,
            'Content-Length': buf.byteLength,
          });
          if (req.method === 'HEAD') { res.end(); return; }
          res.end(buf);
          return;
        }
      }

      if (pathname.startsWith('/updates/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const updatesDir = path.resolve(process.env.UPDATES_DIR || path.join(os.tmpdir(), 'xfreedesk-updates'));
        const relFile = path.basename(decodeURIComponent(pathname.slice('/updates/'.length)));
        const filePath = path.join(updatesDir, relFile);
        if (!relFile || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const stat = fs.statSync(filePath);
        const total = stat.size;
        const ext = path.extname(relFile).toLowerCase();
        const rangeHeader = req.headers.range;
        if (req.method === 'GET' && !rangeHeader && (ext === '.exe' || ext === '.dmg')) {
          db.recordAccessLog({
            path: `/updates/${relFile}`,
            ip: getClientIp(req),
            userAgent: String(req.headers['user-agent'] || ''),
            createdAt: Date.now(),
          }).catch(() => {});
        }
        const contentType =
          ext === '.yml' || ext === '.yaml'
            ? 'text/yaml; charset=utf-8'
            : 'application/octet-stream';
        if (rangeHeader && rangeHeader.startsWith('bytes=')) {
          const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
          const start = parseInt(startStr, 10) || 0;
          const end = endStr ? Math.min(total - 1, parseInt(endStr, 10)) : total - 1;
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
            'Content-Type': contentType,
          });
          if (req.method === 'HEAD') { res.end(); return; }
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }

        res.writeHead(200, {
          'Content-Length': total,
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
        });
        if (req.method === 'HEAD') { res.end(); return; }
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      try {
        if (pathname === '/api/auth/capabilities' && req.method === 'GET') {
          sendHttpJson(res, 200, {
            ok: true,
            dbMode: db.mode,
            status: { smtp: isSmtpReady(), wechat: isWechatReady(), sms: isSmsReady() },
          });
          return;
        }

        if (pathname === '/api/auth/send-code' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const method = body.method === 'phone' ? 'phone' : 'email';
          const target = String(body.target || '').trim().toLowerCase();
          if (!target) {
            sendHttpJson(res, 400, { ok: false, error: '请输入邮箱或手机号' });
            return;
          }

          const code = String(Math.floor(100000 + Math.random() * 900000));
          const cfg = getEnvConfig();

          if (method === 'email') {
            if (!isSmtpReady()) {
              sendHttpJson(res, 400, { ok: false, error: '服务端未开启邮件验证码服务' });
              return;
            }
            const transporter = nodemailer.createTransport({
              host: cfg.smtp.host,
              port: cfg.smtp.port,
              secure: cfg.smtp.port === 465,
              auth: { user: cfg.smtp.user, pass: cfg.smtp.pass },
            });
            await transporter.sendMail({
              from: cfg.smtp.user,
              replyTo: cfg.smtp.user,
              to: target,
              subject: `XFreeDesk 邮箱确认码：${code}`,
              text: `您好，您本次在 XFreeDesk 使用的确认码为 ${code}，有效期 5 分钟。`,
              html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#f5f5f7;border-radius:12px;"><div style="background:#ffffff;padding:24px;border-radius:10px;border:1px solid #e5e7eb;"><h2 style="margin:0 0 12px;font-size:18px;color:#1d1d1f;">XFreeDesk 邮箱确认</h2><p style="margin:0 0 16px;font-size:14px;color:#4b5563;">您好，您本次操作的 6 位数字确认码如下（5 分钟内有效）：</p><div style="font-size:28px;font-weight:700;letter-spacing:4px;color:#007aff;padding:12px 16px;background:#f2f2f7;border-radius:8px;text-align:center;">${code}</div><p style="margin:16px 0 0;font-size:12px;color:#8e8e93;">此邮件由 XFreeDesk 服务端发出，请勿泄露给他人。</p></div></div>`,
            });
          } else {
            if (!isSmsReady()) {
              sendHttpJson(res, 400, { ok: false, error: '服务端未开启手机短信服务' });
              return;
            }
            const smsRes = await fetch(cfg.sms.webhookUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(cfg.sms.apiKey ? { Authorization: `Bearer ${cfg.sms.apiKey}` } : {}),
              },
              body: JSON.stringify({ phone: target, code }),
            });
            if (!smsRes.ok) {
              sendHttpJson(res, 502, { ok: false, error: `短信网关返回错误 (${smsRes.status})` });
              return;
            }
          }

          await db.saveVerifyCode(target, code, Date.now() + 5 * 60 * 1000);
          sendHttpJson(res, 200, { ok: true, expiresInSec: 300 });
          return;
        }

        if (pathname === '/api/auth/register' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const method = (body.method === 'phone' ? 'phone' : 'email') as 'email' | 'phone';
          const identifier = String(body.identifier || '').trim().toLowerCase();
          const password = String(body.password || '');
          const code = String(body.code || '').trim();
          const displayName = String(body.displayName || '').trim();

          if (!identifier || !password || password.length < 6) {
            sendHttpJson(res, 400, { ok: false, error: '请填写完整账号且密码不少于 6 位' });
            return;
          }

          const valid = await db.consumeVerifyCode(identifier, code);
          if (!valid) {
            sendHttpJson(res, 400, { ok: false, error: '验证码错误或已过期，请先点击发送验证码' });
            return;
          }

          const existing = await db.findUserByIdentifier(identifier);
          if (existing) {
            sendHttpJson(res, 409, { ok: false, error: '该账号已注册，请直接登录' });
            return;
          }

          const newUser = {
            id: crypto.randomUUID(),
            identifier,
            method,
            displayName:
              displayName ||
              (method === 'email' ? identifier.split('@')[0] : `用户 ${identifier.slice(-4)}`),
            passwordHash: hashPassword(password),
            createdAt: Date.now(),
          };
          await db.createUser(newUser);
          await db.recordLoginLog({
            userId: newUser.id,
            identifier: newUser.identifier,
            method: `${newUser.method}-reg`,
            ip: getClientIp(req),
            userAgent: String(body.clientDevice || req.headers['user-agent'] || '').slice(0, 200),
            createdAt: Date.now(),
          }).catch(() => {});

          sendHttpJson(res, 200, {
            ok: true,
            token: signToken(newUser.id),
            user: {
              id: newUser.id,
              identifier: newUser.identifier,
              method: newUser.method,
              displayName: newUser.displayName,
            },
          });
          return;
        }

        if (pathname === '/api/auth/login' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const method = (body.method === 'phone' ? 'phone' : 'email') as 'email' | 'phone';
          const identifier = String(body.identifier || '').trim().toLowerCase();
          const password = String(body.password || '');
          const code = String(body.code || '').trim();

          if (!identifier) {
            sendHttpJson(res, 400, { ok: false, error: '请输入账号' });
            return;
          }

          let user = await db.findUserByIdentifier(identifier);

          if (method === 'phone' && code) {
            const valid = await db.consumeVerifyCode(identifier, code);
            if (!valid) {
              sendHttpJson(res, 401, { ok: false, error: '短信验证码错误或已过期' });
              return;
            }
            if (!user) {
              user = {
                id: crypto.randomUUID(),
                identifier,
                method: 'phone',
                displayName: `手机用户 ${identifier.slice(-4)}`,
                passwordHash: hashPassword(crypto.randomBytes(12).toString('hex')),
                createdAt: Date.now(),
              };
              await db.createUser(user);
            }
          } else {
            if (!user) {
              sendHttpJson(res, 404, { ok: false, error: '该账号尚未注册，请先切换到「注册账号」' });
              return;
            }
            if (!verifyPassword(password, user.passwordHash)) {
              sendHttpJson(res, 401, { ok: false, error: '密码错误，请检查后重试' });
              return;
            }
          }

          await db.recordLoginLog({
            userId: user.id,
            identifier: user.identifier,
            method: user.method,
            ip: getClientIp(req),
            userAgent: String(body.clientDevice || req.headers['user-agent'] || '').slice(0, 200),
            createdAt: Date.now(),
          }).catch(() => {});

          sendHttpJson(res, 200, {
            ok: true,
            token: signToken(user.id),
            user: {
              id: user.id,
              identifier: user.identifier,
              method: user.method,
              displayName: user.displayName,
            },
          });
          return;
        }

        if (pathname === '/api/auth/reset-password' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const identifier = String(body.identifier || '').trim().toLowerCase();
          const code = String(body.code || '').trim();
          const newPassword = String(body.newPassword || '');

          const valid = await db.consumeVerifyCode(identifier, code);
          if (!valid) {
            sendHttpJson(res, 400, { ok: false, error: '验证码错误或已过期' });
            return;
          }
          if (newPassword.length < 6) {
            sendHttpJson(res, 400, { ok: false, error: '新密码不少于 6 位' });
            return;
          }
          const updated = await db.updateUserPassword(identifier, hashPassword(newPassword));
          if (!updated) {
            sendHttpJson(res, 404, { ok: false, error: '该账号尚未注册' });
            return;
          }
          sendHttpJson(res, 200, { ok: true });
          return;
        }

        if (pathname === '/api/auth/wx-qr/create' && req.method === 'POST') {
          if (!isWechatReady()) {
            sendHttpJson(res, 400, { ok: false, unconfigured: true, error: '服务端未开启微信扫码登录' });
            return;
          }
          const cfg = getEnvConfig().wechat;
          const state = crypto.randomBytes(12).toString('hex');
          await db.createWxSession(state, Date.now() + 5 * 60 * 1000);
          const oauthUrl =
            `https://open.weixin.qq.com/connect/qrconnect?appid=${encodeURIComponent(cfg.appId)}` +
            `&redirect_uri=${encodeURIComponent(cfg.redirectUri)}` +
            `&response_type=code&scope=snsapi_login&state=${state}#wechat_redirect`;
          const svg = await QRCode.toString(oauthUrl, { type: 'svg', margin: 1, width: 144 });
          sendHttpJson(res, 200, { ok: true, state, qrSvg: svg, oauthUrl });
          return;
        }

        if (pathname === '/api/auth/wx-qr/status' && req.method === 'GET') {
          const state = urlObj.searchParams.get('id') || '';
          const sess = await db.getWxSession(state);
          if (!sess || Number(sess.expiresAt) < Date.now()) {
            sendHttpJson(res, 200, { ok: true, status: 'expired' });
            return;
          }
          sendHttpJson(res, 200, {
            ok: true,
            status: sess.status,
            displayName: sess.displayName,
            identifier: sess.identifier,
            token: sess.token,
            error: sess.error,
          });
          return;
        }

        if (pathname === '/api/auth/wechat/callback' && req.method === 'GET') {
          const code = urlObj.searchParams.get('code') || '';
          const state = urlObj.searchParams.get('state') || '';
          const sess = await db.getWxSession(state);
          if (!sess || !code) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h3>微信授权参数无效或已过期</h3>');
            return;
          }
          const cfg = getEnvConfig().wechat;
          const tokenUrl =
            `https://api.weixin.qq.com/sns/oauth2/access_token?appid=${encodeURIComponent(cfg.appId)}` +
            `&secret=${encodeURIComponent(cfg.appSecret)}&code=${encodeURIComponent(code)}&grant_type=authorization_code`;
          const wxTokenRes = await (await fetch(tokenUrl)).json() as { access_token?: string; openid?: string; errmsg?: string };
          if (!wxTokenRes.access_token || !wxTokenRes.openid) {
            await db.updateWxSession(state, { status: 'error', error: wxTokenRes.errmsg || '微信 Token 换取失败' });
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<h3>微信授权失败</h3>`);
            return;
          }

          const userInfoUrl = `https://api.weixin.qq.com/sns/userinfo?access_token=${encodeURIComponent(wxTokenRes.access_token)}&openid=${encodeURIComponent(wxTokenRes.openid)}&lang=zh_CN`;
          const wxUser = await (await fetch(userInfoUrl)).json() as { nickname?: string; unionid?: string };
          const wxId = wxUser.unionid || wxTokenRes.openid;
          const nickname = wxUser.nickname || '微信用户';

          let user = await db.findUserByIdentifier(wxId);
          if (!user) {
            user = {
              id: crypto.randomUUID(),
              identifier: wxId,
              method: 'wechat',
              displayName: nickname,
              passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')),
              createdAt: Date.now(),
            };
            await db.createUser(user);
          }
          await db.updateWxSession(state, {
            status: 'confirmed',
            displayName: user.displayName,
            identifier: wxId,
            token: signToken(user.id),
          });

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body style="font-family:sans-serif;text-align:center;padding-top:60px"><h2>微信登录成功</h2><p>请返回 XFreeDesk 桌面客户端。</p></body></html>');
          return;
        }

        if (pathname === '/api/devices/bind' && req.method === 'POST') {
          const authHeader = String(req.headers.authorization || '');
          const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
          const uid = verifyToken(token);
          if (!uid || uid === 'admin') {
            sendHttpJson(res, 401, { ok: false, error: '请先登录账号' });
            return;
          }
          const body = await readJsonBody(req);
          const deviceId = normalizeId(String(body.deviceId || ''));
          const deviceName = String(body.deviceName || deviceId).slice(0, 120);
          const devPlatform = String(body.platform || 'win32').slice(0, 32);
          if (!deviceId) {
            sendHttpJson(res, 400, { ok: false, error: '设备识别码无效' });
            return;
          }
          await db.bindDevice({
            userId: uid,
            deviceId,
            deviceName,
            platform: devPlatform,
            boundAt: Date.now(),
          });
          sendHttpJson(res, 200, { ok: true });
          return;
        }

        if (pathname === '/api/devices/unbind' && req.method === 'POST') {
          const authHeader = String(req.headers.authorization || '');
          const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
          const uid = verifyToken(token);
          if (!uid || uid === 'admin') {
            sendHttpJson(res, 401, { ok: false, error: '请先登录账号' });
            return;
          }
          const body = await readJsonBody(req);
          const deviceId = normalizeId(String(body.deviceId || ''));
          const removed = deviceId ? await db.unbindDevice(uid, deviceId) : false;
          sendHttpJson(res, 200, { ok: removed });
          return;
        }

        if (pathname === '/api/devices/mine' && req.method === 'GET') {
          const authHeader = String(req.headers.authorization || '');
          const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
          const uid = verifyToken(token);
          if (!uid || uid === 'admin') {
            sendHttpJson(res, 401, { ok: false, error: '请先登录账号' });
            return;
          }
          const rows = await db.listUserDevices(uid);
          const devices = rows.map((r) => {
            const peer = peers.get(r.deviceId);
            const isOnline = Boolean(peer && peer.ws.readyState === WebSocket.OPEN);
            return {
              deviceId: r.deviceId,
              deviceName: isOnline && peer ? peer.deviceName : r.deviceName,
              platform: isOnline && peer ? peer.platform : r.platform,
              boundAt: r.boundAt,
              online: isOnline,
            };
          });
          sendHttpJson(res, 200, { ok: true, devices });
          return;
        }
      } catch (err) {
        sendHttpJson(res, 400, { ok: false, error: (err as Error).message });
        return;
      }

          if (pathname === '/api/admin/login' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const expected = process.env.ADMIN_PASSWORD || 'XFreeAdmin2026!';
            if (String(body.password || '') !== expected) {
              sendHttpJson(res, 401, { ok: false, error: '管理员密码错误' });
              return;
            }
            sendHttpJson(res, 200, { ok: true, token: signToken('admin') });
            return;
          }

          if (pathname === '/api/admin/overview' && req.method === 'GET') {
            const auth = String(req.headers.authorization || '');
            const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
            if (!verifyToken(token, 'admin')) {
              sendHttpJson(res, 401, { ok: false, error: '未授权或登录已过期' });
              return;
            }
            const summary = await db.getAdminSummary();
            const rawPeers = Array.from(peers.values())
              .filter((p) => p.ws.readyState === WebSocket.OPEN)
              .map((p) => ({
                deviceId: p.deviceId,
                deviceName: p.deviceName,
                platform: p.platform,
                allowControl: p.allowControl,
                ip: p.ip,
                connectedAt: p.connectedAt,
              }));

            const uniqueIps = Array.from(
              new Set([
                ...rawPeers.map((p) => p.ip),
                ...summary.recentLogins.map((l) => l.ip),
                ...summary.recentVisits.map((v) => v.ip),
              ])
            );
            const locEntries = await Promise.all(
              uniqueIps.map(async (ip) => [ip, await resolveIpLocation(ip)] as const)
            );
            const locMap = new Map<string, string>(locEntries);

            const onlinePeers = rawPeers.map((p) => ({ ...p, location: locMap.get(p.ip) || '未知地区' }));
            const recentLogins = summary.recentLogins.map((l) => ({ ...l, location: locMap.get(l.ip) || '未知地区' }));
            const recentVisits = summary.recentVisits.map((v) => ({ ...v, location: locMap.get(v.ip) || '未知地区' }));

            const regionCounts = new Map<string, number>();
            for (const row of [...onlinePeers, ...recentLogins, ...recentVisits]) {
              const shortRegion = (row.location || '未知地区').split(' · ')[0];
              regionCounts.set(shortRegion, (regionCounts.get(shortRegion) || 0) + 1);
            }
            const regionStats = Array.from(regionCounts.entries())
              .map(([region, count]) => ({ region, count }))
              .sort((a, b) => b.count - a.count)
              .slice(0, 10);

            const platformCounts = new Map<string, number>();
            for (const p of onlinePeers) {
              const k = /darwin|mac/i.test(p.platform) ? 'macOS' : /win/i.test(p.platform) ? 'Windows' : (p.platform || '其他');
              platformCounts.set(k, (platformCounts.get(k) || 0) + 1);
            }
            for (const d of summary.recentDevices || []) {
              const k = /darwin|mac/i.test(d.platform) ? 'macOS' : /win/i.test(d.platform) ? 'Windows' : (d.platform || '其他');
              platformCounts.set(k, (platformCounts.get(k) || 0) + 1);
            }
            const platformStats = Array.from(platformCounts.entries())
              .map(([platform, count]) => ({ platform, count }))
              .sort((a, b) => b.count - a.count);

            let releaseFiles: Array<{ name: string; size: number; mtimeMs: number }> = [];
            try {
              if (fs.existsSync(updatesDir)) {
                releaseFiles = fs.readdirSync(updatesDir)
                  .map((name) => {
                    const st = fs.statSync(path.join(updatesDir, name));
                    return st.isFile() ? { name, size: st.size, mtimeMs: st.mtimeMs } : null;
                  })
                  .filter((x): x is { name: string; size: number; mtimeMs: number } => Boolean(x))
                  .sort((a, b) => b.mtimeMs - a.mtimeMs);
              }
            } catch {
              // ignore
            }

            sendHttpJson(res, 200, {
              ok: true,
              latestVersion: readLatestUpdateVersion(),
              providers: { smtp: isSmtpReady(), wechat: isWechatReady(), sms: isSmsReady() },
              serverHealth: {
                uptimeSec: Math.round(process.uptime()),
                memMb: Math.round(process.memoryUsage().rss / 1048576),
                dbMode: db.mode,
              },
              onlineCount: onlinePeers.length,
              onlinePeers,
              regionStats,
              platformStats,
              releaseFiles,
              summary: {
                ...summary,
                recentLogins,
                recentVisits,
              },
            });
            return;
          }

          if (pathname === '/api/admin/users/reset-password' && req.method === 'POST') {
            const auth = String(req.headers.authorization || '');
            const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
            if (!verifyToken(token, 'admin')) {
              sendHttpJson(res, 401, { ok: false, error: '未授权或登录已过期' });
              return;
            }
            const body = await readJsonBody(req);
            const identifier = String(body.identifier || '').trim().toLowerCase();
            const newPassword = String(body.newPassword || '');
            if (!identifier || newPassword.length < 6) {
              sendHttpJson(res, 400, { ok: false, error: '账号不能为空且新密码不少于 6 位' });
              return;
            }
            const ok = await db.updateUserPassword(identifier, hashPassword(newPassword));
            if (!ok) {
              sendHttpJson(res, 404, { ok: false, error: '未找到该用户' });
              return;
            }
            sendHttpJson(res, 200, { ok: true });
            return;
          }

          if (pathname === '/api/admin/users/delete' && req.method === 'POST') {
            const auth = String(req.headers.authorization || '');
            const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
            if (!verifyToken(token, 'admin')) {
              sendHttpJson(res, 401, { ok: false, error: '未授权或登录已过期' });
              return;
            }
            const body = await readJsonBody(req);
            const identifier = String(body.identifier || '').trim().toLowerCase();
            if (!identifier) {
              sendHttpJson(res, 400, { ok: false, error: '账号不能为空' });
              return;
            }
            const ok = await db.deleteUser(identifier);
            if (!ok) {
              sendHttpJson(res, 404, { ok: false, error: '未找到该用户' });
              return;
            }
            sendHttpJson(res, 200, { ok: true });
            return;
          }

          if (pathname === '/api/admin/peers/kick' && req.method === 'POST') {
            const auth = String(req.headers.authorization || '');
            const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
            if (!verifyToken(token, 'admin')) {
              sendHttpJson(res, 401, { ok: false, error: '未授权或登录已过期' });
              return;
            }
            const body = await readJsonBody(req);
            const deviceId = normalizeId(String(body.deviceId || ''));
            const peer = peers.get(deviceId);
            if (!peer) {
              sendHttpJson(res, 404, { ok: false, error: '设备不在线或已断开' });
              return;
            }
            try { peer.ws.close(4000, 'Kicked by admin'); } catch { /* ignore */ }
            peers.delete(deviceId);
            sendHttpJson(res, 200, { ok: true });
            return;
          }

          if (pathname === '/api/admin/devices' && req.method === 'GET') {
            const auth = String(req.headers.authorization || '');
            const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
            if (!verifyToken(token, 'admin')) {
              sendHttpJson(res, 401, { ok: false, error: '未授权或登录已过期' });
              return;
            }
            const q = String(urlObj.searchParams.get('q') || '').trim();
            const platform = String(urlObj.searchParams.get('platform') || 'all').trim();
            const page = Math.max(1, Number(urlObj.searchParams.get('page') || 1) || 1);
            const pageSize = Math.min(100, Math.max(10, Number(urlObj.searchParams.get('pageSize') || 30) || 30));
            const result = await db.queryAdminDevices({ q, platform, page, pageSize });
            const items = result.items.map((d) => {
              const peer = peers.get(normalizeId(d.deviceId));
              return { ...d, online: Boolean(peer && peer.ws.readyState === WebSocket.OPEN) };
            });
            sendHttpJson(res, 200, { ok: true, total: result.total, page, pageSize, items });
            return;
          }

          if (pathname === '/api/admin/devices/unbind' && req.method === 'POST') {
            const auth = String(req.headers.authorization || '');
            const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
            if (!verifyToken(token, 'admin')) {
              sendHttpJson(res, 401, { ok: false, error: '未授权或登录已过期' });
              return;
            }
            const body = await readJsonBody(req);
            const userId = String(body.userId || '').trim();
            const deviceId = String(body.deviceId || '').trim();
            if (!userId || !deviceId) {
              sendHttpJson(res, 400, { ok: false, error: '缺少 userId 或 deviceId' });
              return;
            }
            const ok = await db.unbindDevice(userId, deviceId);
            sendHttpJson(res, 200, { ok });
            return;
          }

          res.writeHead(404);
      res.end();
    });

    let lastLatestMtimeMs = 0;
    let lastAnnouncedVersion = readLatestUpdateVersion();
    try {
      const ymlPath = path.join(updatesDir, 'latest.yml');
      if (fs.existsSync(ymlPath)) lastLatestMtimeMs = fs.statSync(ymlPath).mtimeMs;
    } catch {
      // ignore
    }

    const wss = new WebSocketServer({ server: httpServer, maxPayload: 16 * 1024 * 1024 });
    const relayRooms = new Map<string, { host?: WebSocket; viewer?: WebSocket }>();

    // Optional native UDP hole-punch & encrypted relay on port + 1 (when ECS firewall opens it)
    const udpPeers = new Map<string, { host?: { address: string; port: number; ts: number }; viewer?: { address: string; port: number; ts: number } }>();
    let udpRelay: dgram.Socket | null = null;
    try {
      udpRelay = dgram.createSocket('udp4');
      udpRelay.on('error', () => { /* ignore if UDP port unavailable */ });
      udpRelay.on('message', (msg, rinfo) => {
        if (msg.length < 20 || msg[0] !== 0x58 || msg[1] !== 0x46) return;
        const ptype = msg[2];
        const sid = msg.subarray(4, 20).toString('hex');
        let room = udpPeers.get(sid);
        if (!room) {
          room = {};
          udpPeers.set(sid, room);
        }
        if (ptype === 0x01 && msg.length >= 21) {
          const role = msg[20] === 1 ? 'host' : 'viewer';
          room[role] = { address: rinfo.address, port: rinfo.port, ts: Date.now() };
          const partner = role === 'host' ? room.viewer : room.host;
          const ipParts = rinfo.address.split('.').map((n) => parseInt(n, 10) || 0);
          const reply = Buffer.alloc(32);
          reply[0] = 0x58; reply[1] = 0x46; reply[2] = 0x02;
          msg.copy(reply, 4, 4, 20);
          reply[20] = ipParts[0] || 0; reply[21] = ipParts[1] || 0; reply[22] = ipParts[2] || 0; reply[23] = ipParts[3] || 0;
          reply.writeUInt16BE(rinfo.port, 24);
          if (partner) {
            const pParts = partner.address.split('.').map((n) => parseInt(n, 10) || 0);
            reply[26] = pParts[0] || 0; reply[27] = pParts[1] || 0; reply[28] = pParts[2] || 0; reply[29] = pParts[3] || 0;
            reply.writeUInt16BE(partner.port, 30);
          }
          udpRelay?.send(reply, rinfo.port, rinfo.address);
          return;
        }
        if (ptype === 0x10) {
          const isHost = room.host && room.host.address === rinfo.address && room.host.port === rinfo.port;
          const target = isHost ? room.viewer : room.host;
          if (target) {
            udpRelay?.send(msg, target.port, target.address);
          }
        }
      });
      udpRelay.bind(port + 1, '0.0.0.0');
    } catch {
      udpRelay = null;
    }
    const updateWatchTimer = setInterval(() => {
      try {
        const ymlPath = path.join(updatesDir, 'latest.yml');
        if (!fs.existsSync(ymlPath)) return;
        const mtimeMs = fs.statSync(ymlPath).mtimeMs;
        if (mtimeMs === lastLatestMtimeMs) return;
        lastLatestMtimeMs = mtimeMs;
        const ver = readLatestUpdateVersion();
        if (ver && ver !== lastAnnouncedVersion) {
          lastAnnouncedVersion = ver;
          for (const client of wss.clients) {
            if (client.readyState === WebSocket.OPEN) {
              sendJson(client, { type: 'app-update-available', version: ver });
            }
          }
        }
      } catch {
        // ignore watch errors
      }
    }, 5000);
    updateWatchTimer.unref?.();

    httpServer.on('error', (err) => reject(err));

    httpServer.listen(port, '0.0.0.0', () => {
      const addr = httpServer.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        port: actualPort,
        dbMode: db.mode,
        close: async () => {
          clearInterval(updateWatchTimer);
          try { udpRelay?.close(); } catch { /* ignore */ }
          await new Promise<void>((res) => wss.close(() => httpServer.close(() => res())));
          await db.close();
        },
      });
    });

    wss.on('connection', (ws, req) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/relay') {
        try { (req.socket as any).setNoDelay?.(true); } catch { /* ignore */ }
        const sid = (reqUrl.searchParams.get('sid') || '').trim();
        const role = reqUrl.searchParams.get('role') === 'host' ? 'host' : 'viewer';
        if (!sid) { ws.close(); return; }
        let room = relayRooms.get(sid);
        if (!room) { room = {}; relayRooms.set(sid, room); }
        room[role] = ws;
        ws.on('message', (data, isBinary) => {
          const partner = role === 'host' ? room?.viewer : room?.host;
          if (partner && partner.readyState === WebSocket.OPEN) {
            partner.send(data, { binary: isBinary });
          }
        });
        ws.on('close', () => {
          const r = relayRooms.get(sid);
          if (r && r[role] === ws) {
            delete r[role];
            if (!r.host && !r.viewer) relayRooms.delete(sid);
          }
        });
        return;
      }

      let currentDeviceId: string | null = null;
      const peerIp = getClientIp(req);

      ws.on('pong', () => {
        if (currentDeviceId) {
          const p = peers.get(currentDeviceId);
          if (p && p.ws === ws) p.isAlive = true;
        }
      });

      ws.on('message', (raw) => {
        if (currentDeviceId) {
          const p = peers.get(currentDeviceId);
          if (p && p.ws === ws) p.isAlive = true;
        }
        let msg: SignalingMessage;
        try {
          msg = JSON.parse(raw.toString()) as SignalingMessage;
        } catch {
          sendJson(ws, { type: 'error', message: 'Invalid JSON payload' });
          return;
        }

        if (msg.type === 'register') {
          const cleanId = normalizeId(msg.deviceId);
          if (!cleanId) {
            sendJson(ws, { type: 'error', message: '设备识别码不能为空' });
            return;
          }
          const prev = peers.get(cleanId);
          if (prev && prev.ws !== ws) {
            try { prev.ws.close(4001, 'replaced'); } catch { /* ignore */ }
          }
          currentDeviceId = cleanId;
          peers.set(cleanId, {
            ws,
            deviceId: cleanId,
            deviceName: msg.deviceName || cleanId,
            platform: msg.platform || 'unknown',
            deviceModel: msg.deviceModel,
            allowControl: msg.allowControl,
            ip: peerIp,
            connectedAt: Date.now(),
            isAlive: true,
          });
          sendJson(ws, {
            type: 'registered',
            deviceId: cleanId,
            latestVersion: readLatestUpdateVersion() || undefined,
          });
          return;
        }

        if (msg.type === 'query-status') {
          const online: Record<string, { online: boolean; allowControl?: boolean; name?: string; platform?: string; deviceModel?: string }> = {};
          for (const rawId of msg.deviceIds) {
            const id = normalizeId(rawId);
            const peer = peers.get(id);
            if (peer && peer.ws.readyState === WebSocket.OPEN) {
              online[id] = {
                online: true,
                allowControl: peer.allowControl,
                name: peer.deviceName,
                platform: peer.platform,
                deviceModel: peer.deviceModel,
              };
            } else {
              online[id] = { online: false };
            }
          }
          sendJson(ws, { type: 'status-result', online });
          return;
        }

        if (!currentDeviceId) {
          sendJson(ws, { type: 'error', message: '请先注册设备识别码' });
          return;
        }

        if (
          msg.type === 'connect-request' ||
          msg.type === 'connect-accepted' ||
          msg.type === 'connect-rejected' ||
          msg.type === 'offer' ||
          msg.type === 'answer' ||
          msg.type === 'ice-candidate' ||
          msg.type === 'disconnect-peer' ||
          msg.type === 'native-signal'
        ) {
          const targetId = normalizeId(msg.targetDeviceId);
          const targetPeer = peers.get(targetId);

          if (!targetPeer || targetPeer.ws.readyState !== WebSocket.OPEN) {
            if (msg.type === 'connect-request') {
              sendJson(ws, {
                type: 'connect-rejected',
                targetDeviceId: currentDeviceId,
                reason: `设备 ${targetId} 当前不在线或未连接到同一信令服务器`,
              });
            }
            return;
          }

          if (msg.type === 'connect-request') {
            if (!targetPeer.allowControl) {
              sendJson(ws, {
                type: 'connect-rejected',
                targetDeviceId: currentDeviceId,
                reason: `设备 ${targetId} 未开启“允许远程控制本机”`,
              });
              return;
            }
            const uid = msg.authToken ? verifyToken(msg.authToken) : null;
            const forwarded = { ...msg, verifiedUserId: uid && uid !== 'admin' ? uid : undefined };
            delete forwarded.authToken;
            sendJson(targetPeer.ws, forwarded);
            return;
          }

          sendJson(targetPeer.ws, msg);
        }
      });

      ws.on('close', () => {
        if (!currentDeviceId) return;
        const entry = peers.get(currentDeviceId);
        if (entry && entry.ws === ws) {
          peers.delete(currentDeviceId);
        }
      });
    });

    // Active WebSocket heartbeat: reap half-open / sleeping / disconnected peers within 15-30s
    const heartbeatTimer = setInterval(() => {
      for (const [id, peer] of peers.entries()) {
        if (peer.ws.readyState !== WebSocket.OPEN) {
          peers.delete(id);
          continue;
        }
        if (!peer.isAlive) {
          try { peer.ws.terminate(); } catch { /* ignore */ }
          peers.delete(id);
          continue;
        }
        peer.isAlive = false;
        try { peer.ws.ping(); } catch {
          try { peer.ws.terminate(); } catch { /* ignore */ }
          peers.delete(id);
        }
      }
    }, 15000);
    heartbeatTimer.unref?.();
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || process.env.SIGNALING_PORT || 9420);
  startSignalingServer(port)
    .then((server) => {
      console.log(`[signaling] Listening on http/ws://0.0.0.0:${server.port} (db: ${server.dbMode})`);
    })
    .catch((err) => {
      console.error('[signaling] Failed to start:', err);
      process.exit(1);
    });
}
