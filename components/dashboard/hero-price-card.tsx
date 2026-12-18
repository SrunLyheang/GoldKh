import type { GoldUnit } from "@/lib/calc/units";
import { formatClockTime } from "@/lib/format/datetime";
import { formatUsd } from "@/lib/format/money";
import { t } from "@/lib/i18n/dictionary";
import { unitLabels } from "@/lib/i18n/unit-labels";
import type { CSSProperties } from "react";
import { COUNT_UP_MS } from "@/lib/ui/use-count-up";
import { useValuePulse } from "@/lib/ui/use-value-pulse";
import { cn } from "@/lib/utils";
import { SparkleField } from "@/components/effects/sparkle-field";
import { CountUpValue } from "./count-up-value";
import { MonoValue } from "./mono-value";
import { Surface } from "./surface";
import { RefreshButton } from "./refresh-button";
import { SegmentedControl } from "./segmented-control";

interface HeroPriceCardProps {
  pricePerTroyOz: string;
  pricePerChi: string;
  pricePerDamlung: string;
  capturedAt: Date;
  isStale: boolean;
  refreshCooldownEndsAt: number | null;
  refreshLockMessage?: string | null;
  // Only devices that have logged a transaction may trigger a manual
  // refresh (the route enforces it too).
  canRefresh?: boolean;
  marketOpen?: boolean;
  displayUnit?: GoldUnit;
  onDisplayUnitChange?: (unit: GoldUnit) => void;
}

export function HeroPriceCard({
  pricePerTroyOz,
  pricePerChi,
  pricePerDamlung,
  capturedAt,
  isStale,
  refreshCooldownEndsAt,
  refreshLockMessage = null,
  canRefresh = true,
  marketOpen = true,
  displayUnit = "damlung",
  onDisplayUnitChange,
}: HeroPriceCardProps) {
  const marketClosed = marketOpen === false;
  const timeLabel = formatClockTime(capturedAt);

  const isChi = displayUnit === "chi";
  const headlinePrice = isChi ? pricePerChi : pricePerDamlung;
  const secondaryPrice = isChi ? pricePerDamlung : pricePerChi;
  const { primary: primaryUnitLabel, secondaryLower: secondaryUnitLabel } =
    unitLabels(displayUnit);

  // Trigger on the unit-independent spot so a unit toggle doesn't pulse.
  const pulsing = useValuePulse(pricePerTroyOz);

  return (
    <Surface size="lg" variant="accent" tilt className="relative overflow-hidden">
      <div className="absolute inset-x-0 top-0 h-1 bg-primary" />
      <SparkleField
        className="pointer-events-none absolute inset-0"
        style={{ opacity: "calc(var(--sparkle-opacity) * 0.6)" }}
      />
      <div className="relative z-10 flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between sm:gap-8">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="tt-label text-label text-muted-foreground">
              {t.hero.pricePer(primaryUnitLabel)}
            </p>
            {onDisplayUnitChange && (
              <SegmentedControl
                ariaLabel="Display unit"
                value={displayUnit}
                onChange={onDisplayUnitChange}
                options={[
                  { value: "chi", label: t.unit.chi },
                  { value: "damlung", label: t.unit.damlung },
                ]}
              />
            )}
          </div>
          {/* The price readout is the dashboard's page title — the only h1
              on the route. The small label above names the unit it's in. */}
          <h1
            className={cn("mt-1.5 block", pulsing && "value-pulse-active")}
            style={{ "--pulse-tone": "var(--primary)" } as CSSProperties}
          >
            {/* Rolls from zero to the live price on every page entry. A
                unit toggle afterwards snaps (see useCountUp's `from`
                mode). Isolated in CountUpValue so the per-frame roll
                doesn't re-render the tilting glass hero card. */}
            <CountUpValue
              target={Number(headlinePrice)}
              from={0}
              durationMs={COUNT_UP_MS}
              format={(value) => formatUsd(String(value))}
              className="tt-display block text-display font-semibold tracking-tight leading-tight sm:text-display-lg"
            />
          </h1>
          <MonoValue tone="muted" className="mt-1.5 block text-detail">
            {formatUsd(pricePerTroyOz)}/oz · {formatUsd(secondaryPrice)}/
            {secondaryUnitLabel}
          </MonoValue>
        </div>
        <div className="flex shrink-0 flex-col items-start gap-2.5 sm:items-end">
          <div className="flex items-center gap-1.5">
            <span
              className={
                isStale
                  ? "h-1.5 w-1.5 bg-muted-foreground"
                  : "h-1.5 w-1.5 bg-state-gain"
              }
            />
            <MonoValue tone="muted" className="tt-label text-label">
              <span className="tt-bracket">
                {isStale ? t.hero.stale : t.hero.live}
              </span>{" "}
              {t.hero.asOf(timeLabel)}
            </MonoValue>
          </div>
          {marketClosed && (
            <MonoValue tone="muted" className="tt-label text-label">
              {t.hero.marketClosed}
            </MonoValue>
          )}
          {canRefresh && (
            <RefreshButton
              cooldownEndsAt={refreshCooldownEndsAt}
              lockMessage={refreshLockMessage}
              marketClosed={marketClosed}
            />
          )}
        </div>
      </div>
      <p className="relative z-10 mt-5 border-t border-(--glass-border-to) pt-4 text-label text-muted-foreground">
        {t.hero.disclaimer}
      </p>
    </Surface>
  );
}
