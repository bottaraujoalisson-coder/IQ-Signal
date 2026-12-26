import { CandlestickChart, Layers, SlidersHorizontal, Terminal, UserCheck } from 'lucide-react';

export type MobileNavTab = 'chart' | 'assets' | 'strategy' | 'history' | 'account';

interface MobileBottomNavProps {
  activeTab: MobileNavTab;
  onChangeTab: (tab: MobileNavTab) => void;
  assetsCount: number;
  signalsCount: number;
  runningOrdersCount?: number;
  connected: boolean;
  cloudSignedIn: boolean;
}

export function MobileBottomNav({
  activeTab,
  onChangeTab,
  assetsCount,
  signalsCount,
  runningOrdersCount = 0,
  connected,
  cloudSignedIn,
}: MobileBottomNavProps) {
  const items: Array<{
    id: MobileNavTab;
    label: string;
    icon: typeof CandlestickChart;
    badge?: string | null;
    badgeColor?: string;
    dotColor?: string;
  }> = [
    {
      id: 'chart',
      label: 'Gráfico',
      icon: CandlestickChart,
    },
    {
      id: 'assets',
      label: 'Ativos',
      icon: Layers,
      badge: assetsCount > 0 ? String(assetsCount) : null,
      badgeColor: runningOrdersCount > 0 ? 'bg-emerald-500' : 'bg-blue-600',
    },
    {
      id: 'strategy',
      label: 'Estratégia',
      icon: SlidersHorizontal,
    },
    {
      id: 'history',
      label: 'Logs',
      icon: Terminal,
    },
    {
      id: 'account',
      label: 'Conta',
      icon: UserCheck,
      dotColor: cloudSignedIn ? 'bg-emerald-400' : connected ? 'bg-blue-400' : undefined,
    },
  ];

  return (
    <nav
      aria-label="Navegação principal mobile"
      data-testid="mobile-bottom-nav"
      className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[#0B101A]/95 backdrop-blur-md border-t border-slate-800/90 pb-safe"
    >
      <div className="grid grid-cols-5 h-16 max-w-lg mx-auto px-1">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeTab(item.id)}
              data-testid={`mobile-tab-${item.id}`}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] rounded-xl transition-colors cursor-pointer ${
                isActive ? 'text-blue-400' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className="relative inline-flex items-center justify-center">
                <Icon className="w-5 h-5" aria-hidden="true" />
                {item.badge && (
                  <span
                    className={`absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full ${
                      item.badgeColor ?? 'bg-blue-600'
                    } text-[9px] font-mono font-bold text-white inline-flex items-center justify-center tabular-nums`}
                  >
                    {item.badge}
                  </span>
                )}
                {!item.badge && item.dotColor && (
                  <span
                    className={`absolute -top-0.5 -right-1 w-2 h-2 rounded-full ${item.dotColor}`}
                    aria-hidden="true"
                  />
                )}
              </span>
              <span className="text-[10px] font-semibold tracking-tight leading-none">
                {item.label}
              </span>
              {isActive && (
                <span
                  className="absolute bottom-1 w-5 h-0.5 rounded-full bg-blue-500"
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
