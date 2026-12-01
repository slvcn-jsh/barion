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

export type CloudAiReadinessDeps = {
  getGatewayConfig?: () => PublicGatewayConfig | null;
  isCloudAllowed?: () => Promise<boolean>;
  hasSession?: () => Promise<boolean>;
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
