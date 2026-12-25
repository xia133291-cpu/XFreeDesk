import * as mysql from 'mysql2/promise';

export interface UserRow {
  id: string;
  identifier: string;
  method: 'email' | 'phone' | 'wechat';
  displayName: string;
  passwordHash: string;
  createdAt: number;
}

export interface VerifyCodeRow {
  code: string;
  expiresAt: number;
}

export interface WxSessionRow {
  state: string;
  status: 'pending' | 'confirmed' | 'error';
  displayName?: string;
  identifier?: string;
  token?: string;
  error?: string;
  expiresAt: number;
}

export interface LoginLogRow {
  userId: string;
  identifier: string;
  method: string;
  ip: string;
  userAgent: string;
  createdAt: number;
}

export interface AccessLogRow {
  path: string;
  ip: string;
  userAgent: string;
  createdAt: number;
}

export interface AdminSummary {
  totalUsers: number;
  totalDevices: number;
  todayLogins: number;
  totalLogins: number;
  todayActiveUsers: number;
  totalActiveUserDays: number;
  todayVisits: number;
  totalVisits: number;
  todayUniqueVisits: number;
  totalUniqueVisits: number;
  todayDownloads: number;
  totalDownloads: number;
  recentUsers: Array<{ id: string; identifier: string; method: string; displayName: string; createdAt: number }>;
  recentLogins: LoginLogRow[];
  recentVisits: AccessLogRow[];
  recentDevices: BoundDeviceRow[];
  dailyStats: Array<{ date: string; visits: number; pv: number; logins: number; downloads: number }>;
  hourlyStats: Array<{ hour: string; visits: number; logins: number }>;
  methodStats: Array<{ method: string; count: number }>;
  downloadBreakdown: Array<{ name: string; count: number }>;
}

export interface BoundDeviceRow {
  userId: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  boundAt: number;
  userIdentifier?: string;
  userDisplayName?: string;
  userMethod?: string;
}

export interface AuthDatabase {
  mode: 'mysql' | 'memory';
  findUserByIdentifier: (identifier: string) => Promise<UserRow | null>;
  createUser: (user: UserRow) => Promise<void>;
  updateUserPassword: (identifier: string, passwordHash: string) => Promise<boolean>;
  deleteUser: (identifier: string) => Promise<boolean>;
  countUsers: () => Promise<number>;
  saveVerifyCode: (target: string, code: string, expiresAt: number) => Promise<void>;
  consumeVerifyCode: (target: string, code: string) => Promise<boolean>;
  createWxSession: (state: string, expiresAt: number) => Promise<void>;
  getWxSession: (state: string) => Promise<WxSessionRow | null>;
  updateWxSession: (state: string, patch: Partial<WxSessionRow>) => Promise<void>;
  bindDevice: (entry: BoundDeviceRow) => Promise<void>;
  unbindDevice: (userId: string, deviceId: string) => Promise<boolean>;
  listUserDevices: (userId: string) => Promise<BoundDeviceRow[]>;
  queryAdminDevices: (opts: { q?: string; platform?: string; page: number; pageSize: number }) => Promise<{ total: number; items: BoundDeviceRow[] }>;
  recordLoginLog: (entry: LoginLogRow) => Promise<void>;
  recordAccessLog: (entry: AccessLogRow) => Promise<void>;
  getAdminSummary: () => Promise<AdminSummary>;
  close: () => Promise<void>;
}

export async function createAuthDatabase(): Promise<AuthDatabase> {
  const host = process.env.MYSQL_HOST;
  if (!host) {
    // Fallback in-memory store for local/offline runs without MySQL configured
    const users = new Map<string, UserRow>();
    const codes = new Map<string, VerifyCodeRow>();
    const wxSessions = new Map<string, WxSessionRow>();
    const userDevices = new Map<string, Map<string, BoundDeviceRow>>();
    const loginLogs: LoginLogRow[] = [];
    const accessLogs: AccessLogRow[] = [];

    return {
      mode: 'memory',
      async findUserByIdentifier(identifier) {
        return users.get(identifier) || null;
      },
      async createUser(user) {
        users.set(user.identifier, user);
      },
      async updateUserPassword(identifier, passwordHash) {
        const u = users.get(identifier);
        if (!u) return false;
        u.passwordHash = passwordHash;
        return true;
      },
      async deleteUser(identifier) {
        return users.delete(identifier);
      },
      async countUsers() {
        return users.size;
      },
      async saveVerifyCode(target, code, expiresAt) {
        codes.set(target, { code, expiresAt });
      },
      async consumeVerifyCode(target, code) {
        const entry = codes.get(target);
        if (!entry || entry.expiresAt < Date.now() || entry.code !== code) return false;
        codes.delete(target);
        return true;
      },
      async createWxSession(state, expiresAt) {
        wxSessions.set(state, { state, status: 'pending', expiresAt });
      },
      async getWxSession(state) {
        return wxSessions.get(state) || null;
      },
      async updateWxSession(state, patch) {
        const curr = wxSessions.get(state);
        if (curr) wxSessions.set(state, { ...curr, ...patch });
      },
      async recordLoginLog(entry) {
        loginLogs.unshift(entry);
        if (loginLogs.length > 500) loginLogs.length = 500;
      },
      async recordAccessLog(entry) {
        accessLogs.unshift(entry);
        if (accessLogs.length > 1000) accessLogs.length = 1000;
      },
      async getAdminSummary() {
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);
        const dayMs = startOfDay.getTime();
        const toDayKey = (ts: number) => {
          const dt = new Date(ts);
          return `${dt.getFullYear()}-${dt.getMonth() + 1}-${dt.getDate()}`;
        };

        const dailyStats: Array<{ date: string; visits: number; pv: number; logins: number; downloads: number }> = [];
        for (let i = 6; i >= 0; i--) {
          const d = new Date(dayMs - i * 86400000);
          const s = d.getTime();
          const e = s + 86400000;
          const label = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
          const dayVisits = accessLogs.filter((x) => x.path === '/' && x.createdAt >= s && x.createdAt < e);
          const dayLogins = loginLogs.filter((x) => x.createdAt >= s && x.createdAt < e);
          const dayDls = accessLogs.filter((x) => x.path.startsWith('/updates/') && /\.(exe|dmg)$/i.test(x.path) && x.createdAt >= s && x.createdAt < e);
          dailyStats.push({
            date: label,
            visits: new Set(dayVisits.map((x) => x.ip)).size,
            pv: dayVisits.length,
            logins: new Set(dayLogins.map((x) => x.userId)).size,
            downloads: dayDls.length,
          });
        }

        const hourlyStats: Array<{ hour: string; visits: number; logins: number }> = [];
        for (let h = 0; h < 24; h++) {
          const s = dayMs + h * 3600000;
          const e = s + 3600000;
          const hVisits = accessLogs.filter((x) => x.path === '/' && x.createdAt >= s && x.createdAt < e);
          const hLogins = loginLogs.filter((x) => x.createdAt >= s && x.createdAt < e);
          hourlyStats.push({
            hour: `${String(h).padStart(2, '0')}:00`,
            visits: new Set(hVisits.map((x) => x.ip)).size,
            logins: new Set(hLogins.map((x) => x.userId)).size,
          });
        }

        const homeVisits = accessLogs.filter((x) => x.path === '/');
        const todayHomeVisits = homeVisits.filter((x) => x.createdAt >= dayMs);
        const totalUvSet = new Set(homeVisits.map((x) => `${toDayKey(x.createdAt)}|${x.ip}`));
        const todayUvSet = new Set(todayHomeVisits.map((x) => x.ip));
        const totalActiveSet = new Set(loginLogs.map((x) => `${toDayKey(x.createdAt)}|${x.userId}`));
        const todayActiveSet = new Set(loginLogs.filter((x) => x.createdAt >= dayMs).map((x) => x.userId));

        const dlLogs = accessLogs.filter((x) => x.path.startsWith('/updates/') && /\.(exe|dmg)$/i.test(x.path));
        const dlMap = new Map<string, number>();
        for (const d of dlLogs) {
          const name = decodeURIComponent(d.path.replace('/updates/', ''));
          dlMap.set(name, (dlMap.get(name) || 0) + 1);
        }
        const downloadBreakdown = Array.from(dlMap.entries())
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10);

        const mMap = new Map<string, number>();
        for (const l of loginLogs) {
          mMap.set(l.method, (mMap.get(l.method) || 0) + 1);
        }
        const methodStats = Array.from(mMap.entries())
          .map(([method, count]) => ({ method, count }))
          .sort((a, b) => b.count - a.count);

        const allDevices: BoundDeviceRow[] = [];
        for (const m of userDevices.values()) {
          for (const d of m.values()) {
            const u = Array.from(users.values()).find((x) => x.id === d.userId);
            allDevices.push({
              ...d,
              userIdentifier: u?.identifier || d.userId,
              userDisplayName: u?.displayName || '-',
              userMethod: u?.method || '',
            });
          }
        }
        allDevices.sort((a, b) => b.boundAt - a.boundAt);

        return {
          totalUsers: users.size,
          totalDevices: allDevices.length,
          todayLogins: loginLogs.filter((x) => x.createdAt >= dayMs).length,
          totalLogins: loginLogs.length,
          todayActiveUsers: todayActiveSet.size,
          totalActiveUserDays: totalActiveSet.size,
          todayVisits: todayHomeVisits.length,
          totalVisits: homeVisits.length,
          todayUniqueVisits: todayUvSet.size,
          totalUniqueVisits: totalUvSet.size,
          todayDownloads: dlLogs.filter((x) => x.createdAt >= dayMs).length,
          totalDownloads: dlLogs.length,
          recentUsers: Array.from(users.values()).sort((a, b) => b.createdAt - a.createdAt).slice(0, 100).map((u) => ({
            id: u.id, identifier: u.identifier, method: u.method, displayName: u.displayName, createdAt: u.createdAt,
          })),
          recentLogins: loginLogs.slice(0, 100),
          recentVisits: accessLogs.slice(0, 100),
          recentDevices: allDevices.slice(0, 100),
          dailyStats,
          hourlyStats,
          methodStats,
          downloadBreakdown,
        };
      },
      async bindDevice(entry) {
        let m = userDevices.get(entry.userId);
        if (!m) { m = new Map(); userDevices.set(entry.userId, m); }
        m.set(entry.deviceId, entry);
      },
      async unbindDevice(userId, deviceId) {
        const m = userDevices.get(userId);
        return m ? m.delete(deviceId) : false;
      },
      async listUserDevices(userId) {
        const m = userDevices.get(userId);
        return m ? Array.from(m.values()).sort((a, b) => b.boundAt - a.boundAt) : [];
      },
      async queryAdminDevices({ q, platform, page, pageSize }) {
        const all: BoundDeviceRow[] = [];
        for (const m of userDevices.values()) {
          for (const d of m.values()) {
            const u = Array.from(users.values()).find((x) => x.id === d.userId);
            all.push({
              ...d,
              userIdentifier: u?.identifier || d.userId,
              userDisplayName: u?.displayName || '-',
              userMethod: u?.method || '',
            });
          }
        }
        const kw = (q || '').trim().toLowerCase();
        const filtered = all
          .filter((d) => {
            if (platform && platform !== 'all' && d.platform !== platform) return false;
            if (!kw) return true;
            return [d.deviceId, d.deviceName, d.userId, d.userIdentifier, d.userDisplayName]
              .some((x) => String(x || '').toLowerCase().includes(kw));
          })
          .sort((a, b) => b.boundAt - a.boundAt);
        const start = Math.max(0, (page - 1) * pageSize);
        return { total: filtered.length, items: filtered.slice(start, start + pageSize) };
      },
      async close() {},
    };
  }

  const pool = mysql.createPool({
    host,
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'xfreedesk',
    waitForConnections: true,
    connectionLimit: 10,
    allowPublicKeyRetrieval: true,
  } as mysql.PoolOptions);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(64) PRIMARY KEY,
      identifier VARCHAR(191) NOT NULL UNIQUE,
      method VARCHAR(16) NOT NULL,
      display_name VARCHAR(128) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS verify_codes (
      target VARCHAR(191) PRIMARY KEY,
      code VARCHAR(16) NOT NULL,
      expires_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS wx_sessions (
      state VARCHAR(64) PRIMARY KEY,
      status VARCHAR(16) NOT NULL,
      display_name VARCHAR(128) NULL,
      identifier VARCHAR(191) NULL,
      token VARCHAR(255) NULL,
      error VARCHAR(255) NULL,
      expires_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS login_logs (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      user_id VARCHAR(64) NOT NULL,
      identifier VARCHAR(191) NOT NULL,
      method VARCHAR(16) NOT NULL,
      ip VARCHAR(64) NOT NULL,
      user_agent VARCHAR(255) NOT NULL,
      created_at BIGINT NOT NULL,
      INDEX idx_login_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS access_logs (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      path VARCHAR(128) NOT NULL,
      ip VARCHAR(64) NOT NULL,
      user_agent VARCHAR(255) NOT NULL,
      created_at BIGINT NOT NULL,
      INDEX idx_access_created (created_at),
      INDEX idx_access_path (path)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_devices (
      user_id VARCHAR(64) NOT NULL,
      device_id VARCHAR(32) NOT NULL,
      device_name VARCHAR(128) NOT NULL,
      platform VARCHAR(32) NOT NULL,
      bound_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, device_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  const getWxSessionFn = async (state: string): Promise<WxSessionRow | null> => {
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT state, status, display_name AS displayName, identifier, token, error, expires_at AS expiresAt FROM wx_sessions WHERE state = ? LIMIT 1',
      [state]
    );
    return (rows[0] as WxSessionRow | undefined) || null;
  };

  return {
    mode: 'mysql',
    async findUserByIdentifier(identifier) {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT id, identifier, method, display_name AS displayName, password_hash AS passwordHash, created_at AS createdAt FROM users WHERE identifier = ? LIMIT 1',
        [identifier]
      );
      return (rows[0] as UserRow | undefined) || null;
    },
    async createUser(user) {
      await pool.query(
        'INSERT INTO users (id, identifier, method, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [user.id, user.identifier, user.method, user.displayName, user.passwordHash, user.createdAt]
      );
    },
    async updateUserPassword(identifier, passwordHash) {
      const [res] = await pool.query<mysql.ResultSetHeader>(
        'UPDATE users SET password_hash = ? WHERE identifier = ?',
        [passwordHash, identifier]
      );
      return res.affectedRows > 0;
    },
    async deleteUser(identifier) {
      const [res] = await pool.query<mysql.ResultSetHeader>(
        'DELETE FROM users WHERE identifier = ?',
        [identifier]
      );
      return res.affectedRows > 0;
    },
    async countUsers() {
      const [rows] = await pool.query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM users');
      return Number(rows[0]?.cnt || 0);
    },
    async saveVerifyCode(target, code, expiresAt) {
      await pool.query(
        'REPLACE INTO verify_codes (target, code, expires_at) VALUES (?, ?, ?)',
        [target, code, expiresAt]
      );
    },
    async consumeVerifyCode(target, code) {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT code, expires_at AS expiresAt FROM verify_codes WHERE target = ? LIMIT 1',
        [target]
      );
      const row = rows[0] as VerifyCodeRow | undefined;
      if (!row || Number(row.expiresAt) < Date.now() || row.code !== code) {
        return false;
      }
      await pool.query('DELETE FROM verify_codes WHERE target = ?', [target]);
      return true;
    },
    async createWxSession(state, expiresAt) {
      await pool.query(
        'INSERT INTO wx_sessions (state, status, expires_at) VALUES (?, ?, ?)',
        [state, 'pending', expiresAt]
      );
    },
    getWxSession: getWxSessionFn,
    async updateWxSession(state, patch) {
      const curr = await getWxSessionFn(state);
      if (!curr) return;
      const merged = { ...curr, ...patch };
      await pool.query(
        'UPDATE wx_sessions SET status = ?, display_name = ?, identifier = ?, token = ?, error = ? WHERE state = ?',
        [merged.status, merged.displayName || null, merged.identifier || null, merged.token || null, merged.error || null, state]
      );
    },
    async recordLoginLog(entry) {
      await pool.query(
        'INSERT INTO login_logs (user_id, identifier, method, ip, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [entry.userId, entry.identifier, entry.method, entry.ip, entry.userAgent.slice(0, 250), entry.createdAt]
      );
    },
    async recordAccessLog(entry) {
      await pool.query(
        'INSERT INTO access_logs (path, ip, user_agent, created_at) VALUES (?, ?, ?, ?)',
        [entry.path.slice(0, 125), entry.ip, entry.userAgent.slice(0, 250), entry.createdAt]
      );
    },
    async getAdminSummary() {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const dayMs = startOfDay.getTime();
      const sevenDaysAgo = dayMs - 6 * 86400000;
      const toDayKey = (ts: number) => {
        const dt = new Date(ts);
        return `${dt.getFullYear()}-${dt.getMonth() + 1}-${dt.getDate()}`;
      };

      const [[uCnt]] = await pool.query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM users');
      const [[devCnt]] = await pool.query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM user_devices');
      const [[lCnt]] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT COUNT(*) AS total, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today, COUNT(DISTINCT CASE WHEN created_at >= ? THEN user_id ELSE NULL END) AS todayUnique, COUNT(DISTINCT CONCAT(DATE(FROM_UNIXTIME(created_at / 1000)), "|", user_id)) AS totalUnique FROM login_logs',
        [dayMs, dayMs]
      );
      const [[vCnt]] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today, COUNT(DISTINCT CASE WHEN created_at >= ? THEN ip ELSE NULL END) AS todayUnique, COUNT(DISTINCT CONCAT(DATE(FROM_UNIXTIME(created_at / 1000)), '|', ip)) AS totalUnique FROM access_logs WHERE path = '/'",
        [dayMs, dayMs]
      );
      const [[dCnt]] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today FROM access_logs WHERE path LIKE '/updates/%.exe' OR path LIKE '/updates/%.dmg'",
        [dayMs]
      );

      const [recentUsers] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT id, identifier, method, display_name AS displayName, created_at AS createdAt FROM users ORDER BY created_at DESC LIMIT 100'
      );
      const [recentLogins] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT user_id AS userId, identifier, method, ip, user_agent AS userAgent, created_at AS createdAt FROM login_logs ORDER BY created_at DESC LIMIT 100'
      );
      const [recentVisits] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT path, ip, user_agent AS userAgent, created_at AS createdAt FROM access_logs ORDER BY created_at DESC LIMIT 100'
      );
      const [recentDevices] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT d.user_id AS userId, d.device_id AS deviceId, d.device_name AS deviceName, d.platform, d.bound_at AS boundAt, u.identifier AS userIdentifier, u.display_name AS userDisplayName, u.method AS userMethod FROM user_devices d LEFT JOIN users u ON d.user_id = u.id ORDER BY d.bound_at DESC LIMIT 100'
      );
      const [visitRows] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT ip, path, created_at AS createdAt FROM access_logs WHERE (path = '/' OR path LIKE '/updates/%.exe' OR path LIKE '/updates/%.dmg') AND created_at >= ?",
        [sevenDaysAgo]
      );
      const [loginRows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT user_id AS userId, created_at AS createdAt FROM login_logs WHERE created_at >= ?',
        [sevenDaysAgo]
      );
      const [methodRows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT method, COUNT(*) AS cnt FROM login_logs GROUP BY method ORDER BY cnt DESC'
      );
      const [dlRows] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT path, COUNT(*) AS cnt FROM access_logs WHERE path LIKE '/updates/%.exe' OR path LIKE '/updates/%.dmg' GROUP BY path ORDER BY cnt DESC LIMIT 10"
      );

      const dailyStats: Array<{ date: string; visits: number; pv: number; logins: number; downloads: number }> = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(dayMs - i * 86400000);
        const s = d.getTime();
        const e = s + 86400000;
        const label = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const dayHome = visitRows.filter((r) => r.path === '/' && Number(r.createdAt) >= s && Number(r.createdAt) < e);
        const dayLogins = loginRows.filter((r) => Number(r.createdAt) >= s && Number(r.createdAt) < e);
        const dayDls = visitRows.filter((r) => r.path !== '/' && Number(r.createdAt) >= s && Number(r.createdAt) < e);
        dailyStats.push({
          date: label,
          visits: new Set(dayHome.map((r) => String(r.ip))).size,
          pv: dayHome.length,
          logins: new Set(dayLogins.map((r) => String(r.userId))).size,
          downloads: dayDls.length,
        });
      }

      const hourlyStats: Array<{ hour: string; visits: number; logins: number }> = [];
      for (let h = 0; h < 24; h++) {
        const s = dayMs + h * 3600000;
        const e = s + 3600000;
        const hHome = visitRows.filter((r) => r.path === '/' && Number(r.createdAt) >= s && Number(r.createdAt) < e);
        const hLogins = loginRows.filter((r) => Number(r.createdAt) >= s && Number(r.createdAt) < e);
        hourlyStats.push({
          hour: `${String(h).padStart(2, '0')}:00`,
          visits: new Set(hHome.map((r) => String(r.ip))).size,
          logins: new Set(hLogins.map((r) => String(r.userId))).size,
        });
      }

      // Fallback day key usage avoided lint warning if unused
      void toDayKey;

      return {
        totalUsers: Number(uCnt?.cnt || 0),
        totalDevices: Number(devCnt?.cnt || 0),
        todayLogins: Number(lCnt?.today || 0),
        totalLogins: Number(lCnt?.total || 0),
        todayActiveUsers: Number(lCnt?.todayUnique || 0),
        totalActiveUserDays: Number(lCnt?.totalUnique || 0),
        todayVisits: Number(vCnt?.today || 0),
        totalVisits: Number(vCnt?.total || 0),
        todayUniqueVisits: Number(vCnt?.todayUnique || 0),
        totalUniqueVisits: Number(vCnt?.totalUnique || 0),
        todayDownloads: Number(dCnt?.today || 0),
        totalDownloads: Number(dCnt?.total || 0),
        recentUsers: recentUsers as AdminSummary['recentUsers'],
        recentLogins: recentLogins as LoginLogRow[],
        recentVisits: recentVisits as AccessLogRow[],
        recentDevices: recentDevices as BoundDeviceRow[],
        dailyStats,
        hourlyStats,
        methodStats: methodRows.map((r) => ({ method: String(r.method || '未知'), count: Number(r.cnt || 0) })),
        downloadBreakdown: dlRows.map((r) => ({
          name: decodeURIComponent(String(r.path || '').replace('/updates/', '')),
          count: Number(r.cnt || 0),
        })),
      };
    },
    async bindDevice(entry) {
      await pool.query(
        'INSERT INTO user_devices (user_id, device_id, device_name, platform, bound_at) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE device_name = VALUES(device_name), platform = VALUES(platform), bound_at = VALUES(bound_at)',
        [entry.userId, entry.deviceId, entry.deviceName, entry.platform, entry.boundAt]
      );
    },
    async unbindDevice(userId, deviceId) {
      const [res] = await pool.query<mysql.ResultSetHeader>(
        'DELETE FROM user_devices WHERE user_id = ? AND device_id = ?',
        [userId, deviceId]
      );
      return res.affectedRows > 0;
    },
    async listUserDevices(userId) {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT user_id AS userId, device_id AS deviceId, device_name AS deviceName, platform, bound_at AS boundAt FROM user_devices WHERE user_id = ? ORDER BY bound_at DESC',
        [userId]
      );
      return rows.map((r) => ({
        userId: String(r.userId),
        deviceId: String(r.deviceId),
        deviceName: String(r.deviceName),
        platform: String(r.platform),
        boundAt: Number(r.boundAt),
      }));
    },
    async queryAdminDevices({ q, platform, page, pageSize }) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (platform && platform !== 'all') {
        where.push('d.platform = ?');
        params.push(platform);
      }
      const kw = (q || '').trim();
      if (kw) {
        const like = `%${kw}%`;
        where.push('(d.device_id LIKE ? OR d.device_name LIKE ? OR d.user_id LIKE ? OR u.identifier LIKE ? OR u.display_name LIKE ?)');
        params.push(like, like, like, like, like);
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const [[cntRow]] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt FROM user_devices d LEFT JOIN users u ON d.user_id = u.id ${whereSql}`,
        params
      );
      const offset = Math.max(0, (page - 1) * pageSize);
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT d.user_id AS userId, d.device_id AS deviceId, d.device_name AS deviceName, d.platform, d.bound_at AS boundAt, u.identifier AS userIdentifier, u.display_name AS userDisplayName, u.method AS userMethod FROM user_devices d LEFT JOIN users u ON d.user_id = u.id ${whereSql} ORDER BY d.bound_at DESC LIMIT ? OFFSET ?`,
        [...params, pageSize, offset]
      );
      return {
        total: Number(cntRow?.cnt || 0),
        items: rows.map((r) => ({
          userId: String(r.userId),
          deviceId: String(r.deviceId),
          deviceName: String(r.deviceName),
          platform: String(r.platform),
          boundAt: Number(r.boundAt),
          userIdentifier: r.userIdentifier ? String(r.userIdentifier) : String(r.userId),
          userDisplayName: r.userDisplayName ? String(r.userDisplayName) : '-',
          userMethod: r.userMethod ? String(r.userMethod) : '',
        })),
      };
    },
    async close() {
      await pool.end();
    },
  };
}
