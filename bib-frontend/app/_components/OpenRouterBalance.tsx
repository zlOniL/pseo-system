'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  formatOpenRouterBalance,
  type OpenRouterCredits,
} from '@/lib/openrouter-credits';

type LoadStatus = 'loading' | 'ready' | 'error';

export default function OpenRouterBalance() {
  const [credits, setCredits] = useState<OpenRouterCredits | null>(null);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const updateVersion = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++updateVersion.current;
    setStatus('loading');
    try {
      const balance = await api.getOpenRouterCredits();
      if (version !== updateVersion.current) return;
      setCredits(balance);
      setStatus('ready');
    } catch {
      if (version === updateVersion.current) setStatus('error');
    }
  }, []);

  useEffect(() => {
    const stream = api.openOpenRouterCreditsStream();
    let initialRequestStarted = false;

    stream.onopen = () => {
      initialRequestStarted = true;
      void refresh();
    };
    stream.onerror = () => {
      if (!initialRequestStarted) {
        initialRequestStarted = true;
        void refresh();
      }
    };
    stream.onmessage = (event: MessageEvent<string>) => {
      const balance = JSON.parse(event.data) as OpenRouterCredits;
      updateVersion.current++;
      setCredits(balance);
      setStatus('ready');
    };

    return () => {
      stream.close();
      updateVersion.current++;
    };
  }, [refresh]);

  const isLoading = status === 'loading';
  const value = status === 'error'
    ? 'Indisponível'
    : credits
      ? formatOpenRouterBalance(credits.balance)
      : 'Consultando…';
  const title = status === 'ready' && credits
    ? `Créditos: ${formatOpenRouterBalance(credits.totalCredits)} · Uso: ${formatOpenRouterBalance(credits.totalUsage)}`
    : status === 'error'
      ? 'Não foi possível consultar o saldo da OpenRouter'
      : 'Consultando saldo da OpenRouter';

  return (
    <div
      className="ml-auto flex h-9 shrink-0 items-center overflow-hidden rounded-lg border border-gray-200 bg-gray-50"
      title={title}
    >
      <div className="flex min-w-[116px] flex-col px-3 leading-none">
        <span className="text-[10px] font-medium uppercase tracking-wide text-gray-400">
          Crédito OpenRouter
        </span>
        <span
          aria-live="polite"
          className={`mt-1 text-xs font-semibold ${status === 'error' ? 'text-red-600' : 'text-gray-800'}`}
        >
          {value}
        </span>
      </div>
      <button
        type="button"
        onClick={() => void refresh()}
        disabled={isLoading}
        aria-label="Atualizar saldo da OpenRouter"
        title="Atualizar saldo"
        className="flex h-full w-9 items-center justify-center border-l border-gray-200 text-gray-400 transition-colors hover:bg-white hover:text-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <svg
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
          className={`h-4 w-4 ${isLoading ? 'animate-spin motion-reduce:animate-none' : ''}`}
        >
          <path
            d="M16.25 6.25V2.5m0 0H12.5m3.75 0-2.2 2.2a6 6 0 1 0 1.32 6.48"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  );
}
