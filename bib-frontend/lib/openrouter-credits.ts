export type OpenRouterCredits = {
  totalCredits: number;
  totalUsage: number;
  balance: number;
};

const USD_FORMATTER = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'USD',
});

export function formatOpenRouterBalance(balance: number): string {
  return USD_FORMATTER.format(balance);
}
