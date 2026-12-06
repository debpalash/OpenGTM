package spend

import (
	"os"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
)

// Ceiling is the effective spend ceiling in USD of a workbook whose stored budget_max_usd is v, and
// whether it is the instance default. NULL means the owner never chose one and reads as the default
// (DEFAULT_RUN_SPEND_CEILING_USD, $10 unless set; 0 = unlimited). A stored value, including 0
// ("unlimited"), is an explicit choice and is returned as is. A result <= 0 means no ceiling.
func Ceiling(v pgtype.Float8) (usd float64, isDefault bool) {
	return CeilingFrom(v, os.Getenv)
}

// CeilingFrom is Ceiling with an explicit environment lookup.
func CeilingFrom(v pgtype.Float8, get func(string) string) (float64, bool) {
	if v.Valid {
		return v.Float64, false
	}
	return config.RunSpendCeilingUSD(get), true
}
