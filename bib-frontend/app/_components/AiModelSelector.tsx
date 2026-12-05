'use client';

import { useEffect, useState } from 'react';
import { api, AI_MODEL_STORAGE_KEY } from '@/lib/api';

const MODEL_LABELS: Record<string, string> = {
  'deepseek/deepseek-v4-flash': 'DeepSeek V4 Flash',
  'z-ai/glm-5.3-flash': 'GLM 5.3 Flash',
};

export default function AiModelSelector() {
  const [models, setModels] = useState<string[]>([]);
  const [selected, setSelected] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.listAiModels().then(({ defaultModel, models: available }) => {
      if (cancelled) return;
      const stored = window.localStorage.getItem(AI_MODEL_STORAGE_KEY);
      const next = stored && available.includes(stored) ? stored : defaultModel;
      window.localStorage.setItem(AI_MODEL_STORAGE_KEY, next);
      setModels(available);
      setSelected(next);
    }).catch(() => {
      if (!cancelled) setLoadFailed(true);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    function syncSelection(event: StorageEvent) {
      if (event.key === AI_MODEL_STORAGE_KEY && event.newValue && models.includes(event.newValue)) {
        setSelected(event.newValue);
      }
    }
    window.addEventListener('storage', syncSelection);
    return () => window.removeEventListener('storage', syncSelection);
  }, [models]);

  function selectModel(model: string) {
    window.localStorage.setItem(AI_MODEL_STORAGE_KEY, model);
    setSelected(model);
  }

  return (
    <label className="flex items-center gap-2 whitespace-nowrap text-xs text-gray-500">
      Modelo IA
      <select
        aria-label="Modelo de IA"
        value={selected}
        onChange={(event) => selectModel(event.target.value)}
        disabled={models.length === 0}
        className="h-8 max-w-[190px] rounded-md border border-gray-200 bg-white px-2 text-xs text-gray-700 outline-none hover:border-gray-300 focus:border-gray-400"
      >
        {models.length === 0 ? <option value="">{loadFailed ? 'Indisponível' : 'Carregando...'}</option> : models.map((model) => (
          <option key={model} value={model}>{MODEL_LABELS[model] ?? model}</option>
        ))}
      </select>
    </label>
  );
}
