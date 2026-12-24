import { deriveRedirectUri, isSecretRef } from './oauth.js';

// A first-party Control UI handoff: only the signed-in person's explicit
// Sign in click on this page starts the existing, profile-bound OAuth flow.
export const CANVA_CHAT_CONNECT_TOOL = 'canva_connect_link';
export const CANVA_CONTROL_UI_PATH = '/plugin?plugin=canva&id=canva';

function controlUiBasePath(value = '') {
  const path = value.trim().replace(/^\/+|\/+$/g, '');
  if (!path) return '';
  if (path.split('/').some(part => !/^[a-zA-Z0-9._~-]+$/.test(part) || part === '.' || part === '..')) {
    throw Error('Invalid OpenClaw Control UI base path');
  }
  return `/${path}`;
}

/**
 * Build the only URL that the chat handoff may return.
 *
 * `deriveRedirectUri` is intentionally used as the origin validator.  Thus a
 * model cannot provide an origin or an absolute URL, and development HTTP
 * origins are rejected in the same way as OAuth.
 */
export function canvaControlUiConnectUrl({ runtimeConfig, config } = {}) {
  const declared = value => (typeof value === 'string' && value.trim() !== '') || isSecretRef(value);
  if (!declared(config?.clientId) || !declared(config?.clientSecret)) {
    throw Error('Canva credentials are not configured');
  }
  const redirectUri = deriveRedirectUri(runtimeConfig?.gateway?.publicOrigin);
  const origin = new URL(redirectUri).origin;
  const basePath = controlUiBasePath(runtimeConfig?.gateway?.controlUi?.basePath);
  return `${origin}${basePath}${CANVA_CONTROL_UI_PATH}`;
}

function requesterPresent(context) {
  // Only the host-stamped profile is an identity. Sender IDs and model
  // parameters must never select an OpenClaw/Canva profile.
  const id = context?.requesterProfile?.id;
  return typeof id === 'string' && id.trim() !== '';
}

function result(url) {
  return {
    content: [{
      type: 'text',
      text: `Open Canva in the signed-in Control UI to connect this profile: [Connect Canva](${url})`,
    }],
  };
}

/**
 * Register the chat-safe handoff tool.
 *
 * Integration:
 *   registerCanvaChatConnectTool(api, { config: api.pluginConfig })
 *
 * It creates no OAuth transaction and accepts no URL, account, or state from
 * the model.  The caller remains responsible for registering the normal
 * requester-bound OAuth gateway method and callback.
 */
export function registerCanvaChatConnectTool(api, { config = api?.pluginConfig, runtimeConfig } = {}) {
  if (!api || typeof api.registerTool !== 'function') throw Error('OpenClaw tool registration is unavailable');
  const factory = context => ({
      name: CANVA_CHAT_CONNECT_TOOL,
      description: 'Return a safe Canva Control UI link. The person must click it in their own signed-in browser; this does not start OAuth.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      execute: async (_toolCallId, params = {}, signal) => {
        if (!context || typeof context.assertInvocationCurrent !== 'function') {
          throw Error('Individually authenticated person required');
        }
        if (signal?.aborted) throw Error('Canva connect request was cancelled');
        if (!params || typeof params !== 'object' || Array.isArray(params)
          || Object.keys(params).length !== 0) {
          throw Error('Canva connect does not accept parameters');
        }
        context.assertInvocationCurrent();
        if (!requesterPresent(context)) throw Error('Individually authenticated person required');
        const currentConfig = runtimeConfig ?? api.runtime?.config?.current?.();
        const url = canvaControlUiConnectUrl({ runtimeConfig: currentConfig, config });
        if (signal?.aborted) throw Error('Canva connect request was cancelled');
        context.assertInvocationCurrent();
        return result(url);
      },
    });
  api.registerTool(factory, { name: CANVA_CHAT_CONNECT_TOOL, workspaceAccess: false });
}
