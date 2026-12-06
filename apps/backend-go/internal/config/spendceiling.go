package config

import (
	"math"
	"strconv"
	"strings"
)

// DefaultRunSpendCeilingUSD is the per-run spend ceiling of a workbook that has none of its own
// (budget_max_usd NULL), used when DEFAULT_RUN_SPEND_CEILING_USD is unset.
const DefaultRunSpendCeilingUSD = 10.0

// RunSpendCeilingUSD reads DEFAULT_RUN_SPEND_CEILING_USD: the ceiling in USD applied to a workbook
// that never set one. 0 means unlimited. Unset or malformed (not a finite number >= 0) reads as the
// $10 default: a typo must never turn the safety net off.
func RunSpendCeilingUSD(get func(string) string) float64 {
	s := strings.TrimSpace(get("DEFAULT_RUN_SPEND_CEILING_USD"))
	if s == "" {
		return DefaultRunSpendCeilingUSD
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f < 0 {
		return DefaultRunSpendCeilingUSD
	}
	return f
}
