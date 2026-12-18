import { createLogger } from './logger.js';

const log = createLogger('strava');
const STRAVA_API_BASE = 'https://www.strava.com/api/v3';
const STRAVA_TOKEN_URL = 'https://www.strava.com/oauth/token';

/**
 * Strava API v3 client using env-configured credentials (loaded via .env / OpenBao).
 *
 * Env vars:
 *   STRAVA_CLIENT_ID      Numeric Strava app Client ID (needed for token refresh)
 *   STRAVA_CLIENT_SECRET  Strava app Client Secret
 *   STRAVA_ACCESS_TOKEN   Current OAuth access token
 *   STRAVA_REFRESH_TOKEN  OAuth refresh token
 */
export class StravaClient {
  constructor() {
    this.accessToken = (process.env.STRAVA_ACCESS_TOKEN || '').trim();
    this.refreshToken = (process.env.STRAVA_REFRESH_TOKEN || '').trim();
    this.expiresAt = 0; // Unix seconds; unknown until first refresh
    this._cachedSummary = null;
    this._cachedAt = 0;
  }

  _syncEnv() {
    if (!this.accessToken && process.env.STRAVA_ACCESS_TOKEN) {
      this.accessToken = process.env.STRAVA_ACCESS_TOKEN.trim();
    }
    if (!this.refreshToken && process.env.STRAVA_REFRESH_TOKEN) {
      this.refreshToken = process.env.STRAVA_REFRESH_TOKEN.trim();
    }
  }

  getStatus() {
    this._syncEnv();
    const hasClientId = Boolean((process.env.STRAVA_CLIENT_ID || '').trim());
    const hasClientSecret = Boolean((process.env.STRAVA_CLIENT_SECRET || '').trim());
    const hasAccessToken = Boolean(this.accessToken);
    const hasRefreshToken = Boolean(this.refreshToken);
    return {
      configured: hasAccessToken || (hasClientId && hasClientSecret && hasRefreshToken),
      hasClientId,
      hasClientSecret,
      hasAccessToken,
      hasRefreshToken,
      canRefresh: hasClientId && hasClientSecret && hasRefreshToken,
    };
  }

  async refreshAccessToken() {
    this._syncEnv();
    const clientId = (process.env.STRAVA_CLIENT_ID || '').trim();
    const clientSecret = (process.env.STRAVA_CLIENT_SECRET || '').trim();
    if (!clientId || !clientSecret || !this.refreshToken) {
      throw new Error('Missing STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, or STRAVA_REFRESH_TOKEN.');
    }
    const res = await fetch(STRAVA_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: this.refreshToken,
      }),
    });
    if (!res.ok) {
      log.warn('refreshAccessToken', 'Strava token refresh failed', { status: res.status });
      throw new Error(`Strava token refresh failed (${res.status}).`);
    }
    const data = await res.json();
    this.accessToken = data.access_token || this.accessToken;
    this.refreshToken = data.refresh_token || this.refreshToken;
    this.expiresAt = Number(data.expires_at || 0);
    log.info('refreshAccessToken', 'Strava access token refreshed', { expiresAt: this.expiresAt });
    return this.accessToken;
  }

  async _request(pathname, { retryOn401 = true } = {}) {
    this._syncEnv();
    if (!this.accessToken && this.getStatus().canRefresh) {
      await this.refreshAccessToken();
    }
    if (!this.accessToken) {
      throw new Error('Strava is not configured.');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (this.expiresAt > 0 && nowSec >= this.expiresAt - 60 && this.getStatus().canRefresh) {
      await this.refreshAccessToken();
    }

    const res = await fetch(`${STRAVA_API_BASE}${pathname}`, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });

    if (res.status === 401 && retryOn401 && this.getStatus().canRefresh) {
      await this.refreshAccessToken();
      return this._request(pathname, { retryOn401: false });
    }
    if (!res.ok) {
      throw new Error(`Strava API error (${res.status}) on ${pathname}`);
    }
    return res.json();
  }

  async getSummary({ maxAgeMs = 120_000 } = {}) {
    const status = this.getStatus();
    if (!status.configured) {
      return { connected: false, status, athlete: null, stats: null, recentRuns: [] };
    }
    if (this._cachedSummary && Date.now() - this._cachedAt < maxAgeMs) {
      return this._cachedSummary;
    }

    const athlete = await this._request('/athlete');
    const [stats, activities] = await Promise.all([
      this._request(`/athletes/${athlete.id}/stats`).catch(() => null),
      this._request('/athlete/activities?per_page=15').catch(() => []),
    ]);

    const recentRuns = (Array.isArray(activities) ? activities : [])
      .filter((a) => a && (a.type === 'Run' || a.sport_type === 'Run' || a.sport_type === 'TrailRun'))
      .slice(0, 8)
      .map((a) => {
        const distanceKm = Number(((a.distance || 0) / 1000).toFixed(2));
        const movingSec = Number(a.moving_time || 0);
        const paceSecPerKm = distanceKm > 0 ? Math.round(movingSec / distanceKm) : null;
        return {
          id: a.id,
          name: a.name || 'Run',
          startDateLocal: a.start_date_local || a.start_date || '',
          distanceKm,
          movingTimeSec: movingSec,
          paceSecPerKm,
          averageHeartrate: a.average_heartrate ?? null,
          totalElevationGain: a.total_elevation_gain ?? 0,
        };
      });

    const summary = {
      connected: true,
      status,
      athlete: {
        id: athlete.id,
        firstName: athlete.firstname || '',
        lastName: athlete.lastname || '',
        city: athlete.city || '',
        state: athlete.state || '',
        profile: athlete.profile || '',
      },
      stats: stats
        ? {
            recentRunCount: stats.recent_run_totals?.count || 0,
            recentRunKm: Number(((stats.recent_run_totals?.distance || 0) / 1000).toFixed(1)),
            ytdRunCount: stats.ytd_run_totals?.count || 0,
            ytdRunKm: Number(((stats.ytd_run_totals?.distance || 0) / 1000).toFixed(1)),
            allRunCount: stats.all_run_totals?.count || 0,
            allRunKm: Number(((stats.all_run_totals?.distance || 0) / 1000).toFixed(1)),
          }
        : null,
      recentRuns,
    };

    this._cachedSummary = summary;
    this._cachedAt = Date.now();
    return summary;
  }
}
