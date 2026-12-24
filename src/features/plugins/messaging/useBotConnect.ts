/**
 * Connecting a messenger, or replacing its credential.
 *
 * The server answers at once when the provider does, and otherwise hands the
 * rest to the channels service (202): the wait goes on here, also when the
 * page is opened again while a connect is still running. An answer that got
 * lost says nothing about the connect itself: what the server has now does. A
 * refusal stays until the next attempt, or until the plugin is connected
 * after all; the form keeps its fields.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import {
  PluginApiError, pluginsApi, waitForOperation,
  type BotCredentialInput, type BotProviderId, type TelegramStatus,
} from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { pluginErrorKeyOf } from '../../../../shared/plugins/errorCodes';
import { usePluginErrors, type PluginErrorWords } from '../pluginErrors';
import { accountLabel, isolated } from './messenger';
import { botStatusKey } from './useBotStatus';

export interface BotConnect {
  /** `checking`: the provider is being asked. `finishing`: the channels service goes on by itself. */
  step: 'idle' | 'checking' | 'finishing';
  refusal: PluginErrorWords | null;
  /** Resolves to whether the account is connected. */
  connect: (credential: BotCredentialInput[BotProviderId]) => Promise<boolean>;
  clearRefusal: () => void;
}

/** Nothing came back, or only that something broke on the way: the work may have been done all the same. */
export const isUnanswered = (error: unknown): boolean =>
  error instanceof PluginApiError && (error.code === 'network' || (error.status >= 500 && !pluginErrorKeyOf(error.code)));

/** What the server has now, after a change whose answer got lost; null after a clear answer, and when nobody answers this either. */
export async function statusAfter(error: unknown, workspaceId: string, provider: string): Promise<TelegramStatus | null> {
  return isUnanswered(error) ? pluginsApi.telegramStatus(workspaceId, provider).catch(() => null) : null;
}

export function useBotConnect({ workspaceId, provider, name, connected, runningOperationId, onChanged }: {
  workspaceId: string;
  provider: string;
  /** The plugin's name in the panel's language. */
  name: string;
  /** An account is connected already. */
  connected: boolean;
  /** A connect the server is still working on, as the status says. */
  runningOperationId: string | null;
  onChanged: () => Promise<void>;
}): BotConnect {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { words } = usePluginErrors(name);
  const [step, setStep] = useState<BotConnect['step']>('idle');
  const [refused, setRefused] = useState<{ error: unknown } | null>(null);
  /** The operation waited for, so the status that lists it too does not start a second wait. */
  const followed = useRef<string | null>(null);
  const wasRunning = useRef(false);
  const page = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    page.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (connected) setRefused(null);
  }, [connected]);

  /** `begin` answers the operation to wait for, or null when the account is connected already. */
  const finish = useCallback(
    async (begin: () => Promise<string | null>, first: BotConnect['step']) => {
      const signal = page.current?.signal;
      setRefused(null);
      setStep(first);
      try {
        const operationId = await begin().catch(async (error: unknown) => {
          const now = await statusAfter(error, workspaceId, provider);
          if (now?.connecting) return now.connecting.operationId;
          // With an account connected before, the status cannot tell whether the new credential is in use.
          if (!connected && now?.integration?.status === 'connected') return null;
          throw error;
        });
        if (operationId) {
          followed.current = operationId;
          setStep('finishing');
          const operation = await waitForOperation(workspaceId, operationId, { signal, timeoutMs: Infinity });
          if (operation.status === 'failed') throw new PluginApiError(operation.errorCode ?? 'provider_operation_failed', 0);
          // The page was left. Whoever opens it again finds the rest in the status.
          if (operation.status !== 'succeeded') return false;
        }
        await onChanged();
        const integration = client.getQueryData<TelegramStatus>(botStatusKey(provider, workspaceId))?.integration;
        const account = accountLabel(provider, integration?.botUsername, integration?.botName);
        toast.success(t('plugins.page.connected', { name }), {
          description: account ? t('plugins.messenger.connect.connectedAs', { account: isolated(account) }) : undefined,
        });
        return true;
      } catch (error) {
        if (!signal?.aborted) setRefused({ error });
        // What the attempt left behind (an address to enter, an earlier problem) is the server's to say.
        void onChanged();
        return false;
      } finally {
        setStep('idle');
      }
    },
    [client, connected, name, onChanged, provider, t, workspaceId],
  );

  const connect = useCallback(
    (credential: BotCredentialInput[BotProviderId]) =>
      finish(async () => {
        const result = await pluginsApi.botConnect(workspaceId, provider as BotProviderId, credential);
        return 'pending' in result ? result.operationId : null;
      }, 'checking'),
    [finish, provider, workspaceId],
  );

  useEffect(() => {
    const ended = wasRunning.current && !runningOperationId;
    wasRunning.current = !!runningOperationId;
    if (step !== 'idle') {
      // Listed while one is being worked on here: it is that one.
      if (runningOperationId) followed.current = runningOperationId;
    } else if (ended) {
      void onChanged();
    } else if (runningOperationId && followed.current !== runningOperationId) {
      void finish(async () => runningOperationId, 'finishing');
    }
  }, [runningOperationId, step, finish, onChanged]);

  return {
    step: step === 'idle' && runningOperationId && !refused ? 'finishing' : step,
    refusal: refused && words(refused.error),
    connect,
    clearRefusal: useCallback(() => setRefused(null), []),
  };
}
