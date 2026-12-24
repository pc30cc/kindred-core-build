/**
 * Connecting a messenger, or replacing its credential.
 *
 * The server answers at once when the provider does, and otherwise hands the
 * rest to the channels service (202): the wait goes on here, also when the
 * page is opened again while a connect is still running. A refusal stays in
 * `refusal`, in words, until the next attempt; the form keeps its fields.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import {
  PluginApiError, pluginsApi, waitForOperation,
  type BotConnectResult, type BotCredentialInput, type BotProviderId, type TelegramStatus,
} from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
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

export function useBotConnect({ workspaceId, provider, name, runningOperationId, onChanged }: {
  workspaceId: string;
  provider: string;
  /** The plugin's name in the panel's language. */
  name: string;
  /** A connect the server is still working on, as the status says. */
  runningOperationId: string | null;
  onChanged: () => Promise<void>;
}): BotConnect {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { words } = usePluginErrors(name);
  const [step, setStep] = useState<BotConnect['step']>('idle');
  const [refusal, setRefusal] = useState<PluginErrorWords | null>(null);
  /** The operation waited for, so the status that lists it too does not start a second wait. */
  const followed = useRef<string | null>(null);
  /** The wait ended without the operation's outcome. */
  const unsettled = useRef(false);
  const wasRunning = useRef(false);
  const busy = useRef(false);
  const page = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    page.current = controller;
    return () => {
      controller.abort();
      followed.current = null;
      busy.current = false;
    };
  }, []);

  const finish = useCallback(
    async (begin: () => Promise<BotConnectResult>, first: BotConnect['step']) => {
      const signal = page.current?.signal;
      busy.current = true;
      setRefusal(null);
      setStep(first);
      try {
        const result = await begin();
        if ('pending' in result) {
          followed.current = result.operationId;
          unsettled.current = true;
          setStep('finishing');
          const operation = await waitForOperation(workspaceId, result.operationId, { signal });
          if (operation.status !== 'succeeded' && operation.status !== 'failed') {
            // Not refused, only slow: the status goes on saying "connecting".
            if (!signal?.aborted) await onChanged();
            return false;
          }
          unsettled.current = false;
          if (operation.status === 'failed') throw new PluginApiError(operation.errorCode ?? 'provider_operation_failed', 0);
        }
        await onChanged();
        const status = client.getQueryData<TelegramStatus>(botStatusKey(provider, workspaceId));
        const account = accountLabel(provider, status?.integration?.botUsername, status?.integration?.botName);
        toast.success(t('plugins.page.connected', { name }), {
          description: account ? t('plugins.messenger.connect.connectedAs', { account: isolated(account) }) : undefined,
        });
        return true;
      } catch (error) {
        if (!signal?.aborted) setRefusal(words(error));
        // What the attempt left behind (an address to enter, an earlier problem) is the server's to say.
        void onChanged();
        return false;
      } finally {
        busy.current = false;
        setStep('idle');
      }
    },
    [client, name, onChanged, provider, t, words, workspaceId],
  );

  const connect = useCallback(
    (credential: BotCredentialInput[BotProviderId]) =>
      finish(() => pluginsApi.botConnect(workspaceId, provider as BotProviderId, credential), 'checking'),
    [finish, provider, workspaceId],
  );

  useEffect(() => {
    if (runningOperationId && followed.current !== runningOperationId && !busy.current) {
      followed.current = runningOperationId;
      void finish(async () => ({ ok: false, pending: true, operationId: runningOperationId }), 'finishing');
    }
    if (wasRunning.current && !runningOperationId) {
      // It ended, maybe after the wait here was given up: the whole page has news.
      if (unsettled.current) setRefusal(null);
      unsettled.current = false;
      void onChanged();
    }
    wasRunning.current = !!runningOperationId;
  }, [runningOperationId, finish, onChanged]);

  return {
    step: step === 'idle' && runningOperationId ? 'finishing' : step,
    refusal,
    connect,
    clearRefusal: useCallback(() => setRefusal(null), []),
  };
}
