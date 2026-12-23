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
  todayLogins: number;
  totalLogins: number;
  todayVisits: number;
  totalVisits: number;
  totalDownloads: number;
  recentUsers: Array<{ id: string; identifier: string; method: string; displayName: string; createdAt: number }>;
  recentLogins: LoginLogRow[];
  recentVisits: AccessLogRow[];
  dailyStats: Array<{ date: string; visits: number; logins: number }>;
}

export interface BoundDeviceRow {
  userId: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  boundAt: number;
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
        const dailyStats: Array<{ date: string; visits: number; logins: number }> = [];
        for (let i = 6; i >= 0; i--) {
          const d = new Date(dayMs - i * 86400000);
          const s = d.getTime();
          const e = s + 86400000;
          const label = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
          dailyStats.push({
            date: label,
            visits: accessLogs.filter((x) => x.path === '/' && x.createdAt >= s && x.createdAt < e).length,
            logins: loginLogs.filter((x) => x.createdAt >= s && x.createdAt < e).length,
          });
        }
        return {
          totalUsers: users.size,
          todayLogins: loginLogs.filter((x) => x.createdAt >= dayMs).length,
          totalLogins: loginLogs.length,
          todayVisits: accessLogs.filter((x) => x.path === '/' && x.createdAt >= dayMs).length,
          totalVisits: accessLogs.filter((x) => x.path === '/').length,
          totalDownloads: accessLogs.filter((x) => x.path.startsWith('/updates/') && /\.(exe|dmg)$/i.test(x.path)).length,
          recentUsers: Array.from(users.values()).sort((a, b) => b.createdAt - a.createdAt).slice(0, 50).map((u) => ({
            id: u.id, identifier: u.identifier, method: u.method, displayName: u.displayName, createdAt: u.createdAt,
          })),
          recentLogins: loginLogs.slice(0, 50),
          recentVisits: accessLogs.slice(0, 50),
          dailyStats,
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

      const [[uCnt]] = await pool.query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM users');
      const [[lCnt]] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT COUNT(*) AS total, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today FROM login_logs',
        [dayMs]
      );
      const [[vCnt]] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today FROM access_logs WHERE path = '/'",
        [dayMs]
      );
      const [[dCnt]] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT COUNT(*) AS total FROM access_logs WHERE path LIKE '/updates/%.exe' OR path LIKE '/updates/%.dmg'"
      );

      const [recentUsers] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT id, identifier, method, display_name AS displayName, created_at AS createdAt FROM users ORDER BY created_at DESC LIMIT 50'
      );
      const [recentLogins] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT user_id AS userId, identifier, method, ip, user_agent AS userAgent, created_at AS createdAt FROM login_logs ORDER BY created_at DESC LIMIT 50'
      );
      const [recentVisits] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT path, ip, user_agent AS userAgent, created_at AS createdAt FROM access_logs ORDER BY created_at DESC LIMIT 50'
      );
      const [visitRows] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT created_at AS createdAt FROM access_logs WHERE path = '/' AND created_at >= ?",
        [sevenDaysAgo]
      );
      const [loginRows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT created_at AS createdAt FROM login_logs WHERE created_at >= ?',
        [sevenDaysAgo]
      );

      const dailyStats: Array<{ date: string; visits: number; logins: number }> = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(dayMs - i * 86400000);
        const s = d.getTime();
        const e = s + 86400000;
        const label = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        dailyStats.push({
          date: label,
          visits: visitRows.filter((r) => Number(r.createdAt) >= s && Number(r.createdAt) < e).length,
          logins: loginRows.filter((r) => Number(r.createdAt) >= s && Number(r.createdAt) < e).length,
        });
      }

      return {
        totalUsers: Number(uCnt?.cnt || 0),
        todayLogins: Number(lCnt?.today || 0),
        totalLogins: Number(lCnt?.total || 0),
        todayVisits: Number(vCnt?.today || 0),
        totalVisits: Number(vCnt?.total || 0),
        totalDownloads: Number(dCnt?.total || 0),
        recentUsers: recentUsers as AdminSummary['recentUsers'],
        recentLogins: recentLogins as LoginLogRow[],
        recentVisits: recentVisits as AccessLogRow[],
        dailyStats,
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
    async close() {
      await pool.end();
    },
  };
}
