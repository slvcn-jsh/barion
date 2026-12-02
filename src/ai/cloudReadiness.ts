import { resolvePublicGatewayConfig, type PublicGatewayConfig } from '@/ai/config';
import { restoreSession } from '@/auth/sessionProvider';
import { cloudTransmissionAllowed } from '@/privacy/preferences';

export type CloudAiReadinessStatus =
  | 'ready'
  | 'unconfigured'
  | 'cloud-consent-required'
  | 'sign-in-required';

export type CloudAiReadiness = {
  status: CloudAiReadinessStatus;
  summary: string;
  actionRoute?: '/privacy' | '/signin';
  actionLabel?: string;
};

export type CloudQuotaSnapshot = {
  burstLimit: number;
  burstRemaining: number;
  burstWindowSeconds: number;
  dailyLimit: number | null;
  dailyRemaining: number | null;
  dailyResetAfterSeconds: number | null;
};

export type CloudConnectionDiagnostic = {
  reachable: boolean;
  authVerified: boolean;
  gatewayStatus: 'ok' | 'degraded' | 'unreachable' | 'blocked';
  quota?: CloudQuotaSnapshot;
  detail: string;
};

export type CloudAiReadinessDeps = {
  getGatewayConfig?: () => PublicGatewayConfig | null;
  isCloudAllowed?: () => Promise<boolean>;
  hasSession?: () => Promise<boolean>;
};

export type CloudConnectionProbeOptions = {
  fetchImplementation?: typeof fetch;
  getGatewayConfig?: () => PublicGatewayConfig | null;
  isCloudAllowed?: () => Promise<boolean>;
  accessTokenProvider?: (forceRefresh?: boolean) => Promise<string | null>;
  timeoutMs?: number;
};

export async function inspectCloudAiReadiness(
  deps: CloudAiReadinessDeps = {},
): Promise<CloudAiReadiness> {
  let config: PublicGatewayConfig | null = null;
  try {
    config = (deps.getGatewayConfig ?? resolvePublicGatewayConfig)();
  } catch {
    config = null;
  }

  if (!config) {
    return {
      status: 'unconfigured',
      summary: 'Offline local mode active. Connect a deployed gateway to enable Smart Generation and cloud Bari chat.',
    };
  }

  const cloudAllowed = deps.isCloudAllowed
    ? await deps.isCloudAllowed()
    : await cloudTransmissionAllowed('ai');

  if (!cloudAllowed) {
    return {
      status: 'cloud-consent-required',
      summary: 'Cloud AI sharing is off on this device. Enable Cloud AI to use Smart Generation and cloud Bari answers.',
      actionRoute: '/privacy',
      actionLabel: 'Enable Cloud AI',
    };
  }

  if (config.accessToken) {
    return {
      status: 'ready',
      summary: 'Smart Generation and source-strict Bari cloud answers are active.',
    };
  }

  const signedIn = deps.hasSession
    ? await deps.hasSession()
    : Boolean((await restoreSession())?.access_token);

  if (!signedIn) {
    return {
      status: 'sign-in-required',
      summary: 'Sign in with your account to unlock Smart Generation and cloud Bari answers.',
      actionRoute: '/signin',
      actionLabel: 'Sign in for Cloud AI',
    };
  }

  return {
    status: 'ready',
    summary: 'Smart Generation and source-strict Bari cloud answers are active.',
  };
}

function readGatewayConfigSafe(getGatewayConfig?: () => PublicGatewayConfig | null): PublicGatewayConfig | null {
  try {
    return (getGatewayConfig ?? resolvePublicGatewayConfig)();
  } catch {
    return null;
  }
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function parseQuotaSnapshot(payload: unknown): CloudQuotaSnapshot | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const record = payload as Record<string, unknown>;
  const burst = record.burst;
  if (!burst || typeof burst !== 'object' || Array.isArray(burst)) return undefined;
  const burstMap = burst as Record<string, unknown>;
  if (
    typeof burstMap.limit !== 'number'
    || typeof burstMap.remaining !== 'number'
    || typeof burstMap.windowSeconds !== 'number'
  ) {
    return undefined;
  }
  const dailyMap =
    record.daily && typeof record.daily === 'object' && !Array.isArray(record.daily)
      ? (record.daily as Record<string, unknown>)
      : null;
  return {
    burstLimit: burstMap.limit,
    burstRemaining: burstMap.remaining,
    burstWindowSeconds: burstMap.windowSeconds,
    dailyLimit: typeof dailyMap?.limit === 'number' ? dailyMap.limit : null,
    dailyRemaining: typeof dailyMap?.remaining === 'number' ? dailyMap.remaining : null,
    dailyResetAfterSeconds: typeof dailyMap?.resetAfterSeconds === 'number' ? dailyMap.resetAfterSeconds : null,
  };
}

/**
 * Probe configured Cloud AI gateway health and read-only user quota on explicit user request.
 * Never transmits network requests when gateway configuration or Cloud AI consent is missing.
 */
export async function probeCloudAiConnection(
  options: CloudConnectionProbeOptions = {},
): Promise<CloudConnectionDiagnostic> {
  const config = readGatewayConfigSafe(options.getGatewayConfig);
  if (!config) {
    return {
      reachable: false,
      authVerified: false,
      gatewayStatus: 'blocked',
      detail: 'No Cloud AI gateway URL is configured on this build.',
    };
  }

  const cloudAllowed = options.isCloudAllowed
    ? await options.isCloudAllowed()
    : await cloudTransmissionAllowed('ai');
  if (!cloudAllowed) {
    return {
      reachable: false,
      authVerified: false,
      gatewayStatus: 'blocked',
      detail: 'Cloud AI sharing is off on this device. Enable Cloud AI before testing connection.',
    };
  }

  const fetchImpl = options.fetchImplementation ?? fetch;
  const timeoutMs = options.timeoutMs ?? 45_000;
  let gatewayStatus: 'ok' | 'degraded' = 'ok';
  try {
    const healthResponse = await fetchWithTimeout(fetchImpl, `${config.gatewayUrl}/v1/health`, { method: 'GET' }, timeoutMs);
    if (!healthResponse.ok) {
      return {
        reachable: false,
        authVerified: false,
        gatewayStatus: 'unreachable',
        detail: `AI gateway health check returned HTTP ${healthResponse.status}.`,
      };
    }
    const healthJson: unknown = await healthResponse.json().catch(() => null);
    if (
      healthJson
      && typeof healthJson === 'object'
      && !Array.isArray(healthJson)
      && (healthJson as Record<string, unknown>).status !== 'ok'
    ) {
      gatewayStatus = 'degraded';
    }
  } catch {
    return {
      reachable: false,
      authVerified: false,
      gatewayStatus: 'unreachable',
      detail: 'AI gateway could not be reached. Check connectivity or retry shortly.',
    };
  }

  const staticToken = config.accessToken?.trim() || null;
  let token = staticToken
    || (options.accessTokenProvider
      ? await options.accessTokenProvider(false).catch(() => null)
      : (await restoreSession().catch(() => null))?.access_token ?? null);

  if (!token) {
    return {
      reachable: true,
      authVerified: false,
      gatewayStatus,
      detail: 'Gateway reachable. Sign in to check authenticated AI quota.',
    };
  }

  try {
    let quotaResponse = await fetchWithTimeout(
      fetchImpl,
      `${config.gatewayUrl}/v1/quota`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      timeoutMs,
    );
    if (quotaResponse.status === 401 && options.accessTokenProvider && !staticToken) {
      token = await options.accessTokenProvider(true).catch(() => null);
      if (token) {
        quotaResponse = await fetchWithTimeout(
          fetchImpl,
          `${config.gatewayUrl}/v1/quota`,
          { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
          timeoutMs,
        );
      }
    }
    if (quotaResponse.status === 401) {
      return {
        reachable: true,
        authVerified: false,
        gatewayStatus,
        detail: 'Gateway reachable, but sign-in token was rejected. Sign in again to use Cloud AI.',
      };
    }
    if (!quotaResponse.ok) {
      return {
        reachable: true,
        authVerified: false,
        gatewayStatus,
        detail: `Gateway reachable, but quota check returned HTTP ${quotaResponse.status}.`,
      };
    }
    const quotaJson: unknown = await quotaResponse.json().catch(() => null);
    const quota = parseQuotaSnapshot(quotaJson);
    const quotaSummary = quota?.dailyLimit !== null && quota?.dailyRemaining !== null && quota
      ? `Cloud AI connected · ${quota.dailyRemaining} / ${quota.dailyLimit} daily requests remaining.`
      : quota
        ? `Cloud AI connected · ${quota.burstRemaining} / ${quota.burstLimit} recent requests remaining.`
        : 'Cloud AI connected.';
    return {
      reachable: true,
      authVerified: true,
      gatewayStatus,
      quota,
      detail: gatewayStatus === 'degraded'
        ? `${quotaSummary} Gateway reports degraded provider setup.`
        : quotaSummary,
    };
  } catch {
    return {
      reachable: true,
      authVerified: false,
      gatewayStatus,
      detail: 'Gateway reachable, but authenticated quota check timed out.',
    };
  }
}
