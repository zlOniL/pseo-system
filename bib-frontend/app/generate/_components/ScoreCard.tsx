"use client";

import { Content } from "@/lib/types";
import { useId, useRef } from "react";

function scoreConfig(score: number) {
  if (score >= 75) return { cls: "bg-emerald-50 border-emerald-200 text-emerald-800", label: "Bom" };
  if (score >= 50) return { cls: "bg-amber-50 border-amber-200 text-amber-800", label: "Aceitável" };
  return { cls: "bg-red-50 border-red-200 text-red-800", label: "Fraco" };
}

export function ScoreCard({ content }: { content: Content }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const score = content.score ?? 0;
  const issues = content.score_issues ?? [];
  const { cls, label } = scoreConfig(score);

  return (
    <div className={`border rounded-xl p-4 ${cls}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-bold">{score}</span>
          <span className="text-sm opacity-70">/100 — {label}</span>
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.showModal()}
          aria-haspopup="dialog"
          className="shrink-0 rounded-lg border border-current/20 px-3 py-1.5 text-xs font-medium hover:bg-white/60 focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Ver mais
        </button>
      </div>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onClick={(event) => {
          if (event.target === event.currentTarget) dialogRef.current?.close();
        }}
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-xl bg-white p-0 text-gray-900 shadow-xl backdrop:bg-black/50"
      >
        <div className="p-5">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 id={titleId} className="text-lg font-semibold">Detalhes da nota</h2>
              <p className="mt-1 text-sm text-gray-500">Nota atual: {score}/100 — {label}</p>
            </div>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm hover:bg-gray-50"
            >
              Fechar
            </button>
          </div>
          {issues.length > 0 ? (
            <>
              <p className="mb-3 text-sm font-medium">Pontos a revisar para chegar a 100:</p>
              <ul className="list-disc space-y-2 pl-5 text-sm text-gray-600">
                {issues.map((issue, i) => (
                  <li key={i} className="break-words">{issue}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-sm text-gray-600">Sem problemas detectados.</p>
          )}
        </div>
      </dialog>
    </div>
  );
}
