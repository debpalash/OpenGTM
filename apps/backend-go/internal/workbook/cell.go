package workbook

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"runtime/debug"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/canonjson"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/colgraph"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/db/gen"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/manifest"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/provcall"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/spend"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
)

const (
	markUncertainTimeout = 5 * time.Second
	maxErrorRunes        = 200
)

// cellOutcome is enrich_cell's return value, reduced to what the row loop uses.
type cellOutcome struct {
	Success bool
	Value   string
	Raw     any // the Python value of a computed cell (HasRaw), threaded to later columns
	HasRaw  bool
	// The rest is what enrich_cell's return dict adds for the in-request cell run:
	// the provider that produced (or, for computed columns, attempted) the cell, the
	// error text of a failed cell (empty = None) and the research metadata.
	Provider                      string
	Err                           string
	Research                      any
	EmailConfidence, VerifyStatus string
	// Skipped is an unmet column condition (status `skipped`): neither completed nor an error.
	Skipped bool
}

type callKind int

const (
	callOK        callKind = iota
	callReject             // reserve/dispatch refused: reason is the cell error
	callTimeout            // runner deadline (asyncio.TimeoutError)
	callException          // any other failure after/around the call
	callInvalid            // spend validation (programming) error; never "uncertain"
	callUnknown            // the runner does not know the provider: skipped
)

// providerCall is the outcome of one provider attempt.
type providerCall struct {
	kind callKind
	resp map[string]any // provider response dict (callOK)
	text string
	// charged is the settled charge of a reserved call (micro-USD; 0 for a replayed
	// settlement): the agent column counts it against its cell budget.
	charged int64
}

func truncRunes(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

// abortErr reports a stop condition that must unwind the whole run: the job
// context was cancelled (lease loss, cancellation, shutdown) or the lease
// fence failed. Cell-local failures are never abort errors.
func abortErr(ctx context.Context, err error) error {
	if errors.Is(err, ErrLeaseLost) || errors.Is(err, ErrClientGone) {
		return err
	}
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	return nil
}

func (rs *runState) credFunc(ctx context.Context) func(string) (string, error) {
	if rs.deps.Creds == nil {
		return nil
	}
	return func(env string) (string, error) { return rs.deps.Creds.Get(ctx, rs.p.WorkspaceID, env) }
}

// runProvider runs one provider through the run's provider runner under the
// run's provider deadline. timedOut is true only when that deadline (not the
// manifest's own timeout, nor job cancellation) expired: Python raises
// asyncio.TimeoutError only then. A returned error is infrastructure (job
// cancelled, runner unavailable, unknown provider, credential lookup).
func (rs *runState) runProvider(ctx context.Context, name string, lead map[string]any, target string) (out providers.Output, timedOut bool, err error) {
	in := providers.Input{Lead: providerLead(lead), Field: target}
	out, err = rs.runner.Run(ctx, rs.p.WorkspaceID, name, in, time.Duration(rs.p.ProviderTimeout*float64(time.Second)))
	if err != nil {
		return providers.Output{}, false, err
	}
	return out, out.Error == "timeout", nil
}

// providerLead is the lead dict a provider sees: the hydrated row without the
// executor's own "__" bookkeeping keys.
func providerLead(lead map[string]any) map[string]any {
	out := make(map[string]any, len(lead))
	for k, v := range lead {
		if !strings.HasPrefix(k, "__") {
			out[k] = v
		}
	}
	return out
}

// prechecker is implemented by runners that can refuse a call before any
// network I/O (a missing credential, a blocked URL): such a call must never
// create a spend attempt.
type prechecker interface {
	precheck(ctx context.Context, name string, lead map[string]any) string
}

// responseDict is the dict run_provider returns for a provider call.
func responseDict(name string, out providers.Output) map[string]any {
	fields := map[string]any{}
	if out.Extra != nil {
		for _, k := range out.Extra.Keys() {
			v, _ := out.Extra.Get(k)
			fields[k] = v
		}
	}
	return map[string]any{
		"provider": name, "success": out.Error == "" && len(fields) > 0, "fields": fields, "confidence": out.Confidence,
		"error": out.Error, "billing_evidence": nil, "license": "unknown",
	}
}

func asFloat(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case int64:
		return float64(x)
	}
	return 0
}

func (rs *runState) markUncertain(ctx context.Context, id spend.Identity) {
	mctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), markUncertainTimeout)
	defer cancel()
	err := tenancy.InWorkspace(mctx, rs.deps.Pool, id.WorkspaceID, func(tx pgx.Tx) error {
		_, e := spend.Transition(mctx, tx, id, "mark_uncertain")
		return e
	})
	if err != nil {
		rs.log.Error("could not mark spend attempt uncertain", "attempt_id", id.AttemptID, "err", err)
	}
}

// afterReserveHook is a test seam: it runs between a successful reserve and the dispatch fence.
var afterReserveHook func()

// releaseBeforeDispatch returns the budget hold of an attempt that was reserved but will never
// be dispatched (client gone, dispatch transaction failed). The transition only applies from
// `reserved`, so an attempt that did reach `dispatched` is never released.
func (rs *runState) releaseBeforeDispatch(ctx context.Context, id spend.Identity) {
	mctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), markUncertainTimeout)
	defer cancel()
	err := tenancy.InWorkspace(mctx, rs.deps.Pool, id.WorkspaceID, func(tx pgx.Tx) error {
		_, e := spend.Transition(mctx, tx, id, "release_before_dispatch")
		return e
	})
	if err != nil {
		rs.log.Error("could not release reserved spend attempt", "attempt_id", id.AttemptID, "err", err)
	}
}

// reservedCall ports execute_reserved_attempt for a paid provider: durable
// admission, fenced dispatch, the provider call, then settlement. Any failure
// after dispatch leaves the attempt `uncertain`. No network I/O happens inside
// a transaction.
func (rs *runState) reservedCall(ctx context.Context, name string, lead map[string]any,
	col column, target, rowIdentity string, exposure, cellLimit int64) (pcall providerCall, perr error) {
	ws, wb := rs.p.WorkspaceID, rs.p.WorkbookID
	if err := rs.clientErr(); err != nil {
		return providerCall{}, err
	}
	var adm spend.Admission
	err := tenancy.InWorkspace(ctx, rs.deps.Pool, ws, func(tx pgx.Tx) error {
		// An in-request cell re-resolves the live run_workbook job inside the reserving
		// transaction, so a queued run that started after the cell was loaded still owns the key.
		if rs.claim == nil {
			if e := rs.resolveLiveJob(ctx, tx); e != nil {
				return e
			}
		}
		var e error
		adm, e = spend.Reserve(ctx, tx, rs.buildReservation(name, lead, col, rowIdentity, exposure, cellLimit))
		return e
	})
	if err != nil {
		if a := abortErr(ctx, err); a != nil {
			return providerCall{}, a
		}
		if errors.Is(err, spend.ErrInvalidInput) {
			rs.log.Error("spend reservation rejected as invalid", "provider", name, "err", err)
			return providerCall{kind: callInvalid, text: truncRunes(err.Error(), maxErrorRunes)}, nil
		}
		return providerCall{kind: callException, text: truncRunes(err.Error(), maxErrorRunes)}, nil
	}
	if !adm.OK {
		return providerCall{kind: callReject, text: adm.Reason}, nil
	}
	id := spend.Identity{WorkspaceID: ws, WorkbookID: wb, AttemptID: adm.ID, ContractHash: adm.ContractHash, Lease: rs.leaseFence()}

	if adm.Status == "settled" {
		return rs.replaySettled(ctx, id)
	}
	if afterReserveHook != nil {
		afterReserveHook()
	}
	// The last point an in-request run may still be cancelled by its client.
	if err := rs.clientErr(); err != nil {
		rs.releaseBeforeDispatch(ctx, id)
		return providerCall{}, err
	}
	// A provider no runner serves (neither Go-native nor a verified manifest) never leaves the
	// process: give the hold back before dispatch rather than leaving an `uncertain` attempt.
	if !rs.serves(name) {
		rs.releaseBeforeDispatch(ctx, id)
		return providerCall{}, fmt.Errorf("workbook: provider %q: %w", name, provcall.ErrUnavailable)
	}
	var dispatched bool
	err = tenancy.InWorkspace(ctx, rs.deps.Pool, ws, func(tx pgx.Tx) error {
		var e error
		dispatched, e = spend.Transition(ctx, tx, id, "dispatch")
		return e
	})
	if err != nil {
		// The dispatch transaction rolled back: the attempt is still `reserved`, so give its hold back.
		rs.releaseBeforeDispatch(ctx, id)
		if a := abortErr(ctx, err); a != nil {
			return providerCall{}, a
		}
		return providerCall{kind: callException, text: truncRunes(err.Error(), maxErrorRunes)}, nil
	}
	if !dispatched {
		return providerCall{kind: callReject, text: "attempt_not_dispatchable"}, nil
	}
	rs.paidDispatched.Store(true)

	// From here the attempt is dispatched: a panic must leave it `uncertain`
	// (it may have reached the provider) and fail only this cell.
	defer func() {
		if r := recover(); r != nil {
			rs.log.Error("paid provider call panicked", "provider", name, "stack", string(debug.Stack()))
			rs.markUncertain(ctx, id)
			pcall, perr = providerCall{kind: callException, text: truncRunes(fmt.Sprintf("panic: %v", r), maxErrorRunes)}, nil
		}
	}()
	out, timedOut, rerr := rs.runProvider(ctx, name, lead, target)
	if ctx.Err() != nil {
		rs.markUncertain(ctx, id)
		return providerCall{}, context.Cause(ctx)
	}
	unknown, unavailable := false, false
	if rerr != nil {
		switch {
		case errors.Is(rerr, provcall.ErrUnknownProvider):
			// The runner has no such provider: nothing can have reached a vendor,
			// so the attempt settles at 0 (confirmed non-billable) below.
			unknown = true
			out = providers.Output{Error: "unknown_provider"}
		case errors.Is(rerr, provcall.ErrUnavailable):
			// No runner in this process serves it: the call never left the process, so the
			// attempt settles at 0 below and the run then fails as unavailable.
			unknown, unavailable = true, true
			out = providers.Output{Error: "provider_unavailable"}
		default:
			// The call was dispatched: whatever the runner reports, it may have
			// reached the vendor, so the attempt stays `uncertain`.
			rs.markUncertain(ctx, id)
			if errors.Is(rerr, provcall.ErrUnauthorized) {
				return providerCall{}, fmt.Errorf("workbook: provider %q: %w", name, rerr)
			}
			return providerCall{kind: callException, text: truncRunes(rerr.Error(), maxErrorRunes)}, nil
		}
	}
	if timedOut {
		rs.markUncertain(ctx, id)
		return providerCall{kind: callTimeout}, nil
	}
	resp := responseDict(name, out)
	if unknown {
		resp["billing_evidence"] = map[string]any{"charged_microusd": int64(0), "reference": out.Error}
	}
	env, err := spend.AccountingEnvelope(name, spend.ProviderResponse(resp), exposure)
	if err != nil {
		rs.markUncertain(ctx, id)
		kind := callException
		if errors.Is(err, spend.ErrInvalidInput) {
			kind = callInvalid
		}
		return providerCall{kind: kind, text: truncRunes(err.Error(), maxErrorRunes)}, nil
	}
	var settled spend.SettleResult
	err = tenancy.InWorkspace(ctx, rs.deps.Pool, ws, func(tx pgx.Tx) error {
		var e error
		settled, e = spend.Settle(ctx, tx, id, env.ChargedMicroUSD, env.AccountingBasis, env.Result)
		return e
	})
	if err != nil || !settled.OK {
		rs.markUncertain(ctx, id)
		if a := abortErr(ctx, err); a != nil {
			return providerCall{}, a
		}
		text := "Provider outcome settlement was not confirmed"
		kind := callException
		if err != nil {
			text = truncRunes(err.Error(), maxErrorRunes)
			if errors.Is(err, spend.ErrInvalidInput) {
				kind = callInvalid
			}
		}
		return providerCall{kind: kind, text: text}, nil
	}
	if unavailable {
		return providerCall{}, fmt.Errorf("workbook: provider %q: %w", name, provcall.ErrUnavailable)
	}
	if unknown {
		return providerCall{kind: callUnknown}, nil
	}
	return providerCall{kind: callOK, resp: env.Result, charged: env.ChargedMicroUSD}, nil
}

// providerInputs is the provider-visible part of the RAW stored row, used as
// the spend operation contract (Python: declarative_operation_contract). It must
// not come from the hydrated/threaded row: that also holds this run's own cell
// values, and a column whose id or name equals a lead field (email, phone, ...)
// would feed its output into later contracts, so a reclaimed run would see
// contract_conflict on cells it already finished.
func providerInputs(lead map[string]any) map[string]any {
	if base, ok := lead[contractInputsKey].(map[string]any); ok {
		out := make(map[string]any, len(base))
		for k, v := range base {
			out[k] = v
		}
		return out
	}
	in := leadStrings(lead)
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

// operationInputs builds the spend contract from the raw row for declarative
// providers and selected verifiers, and the hydrated row for other providers.
func (rs *runState) operationInputs(name string, lead map[string]any, col column) map[string]any {
	if _, explicit := col.explicitChain(); col.isVerifyColumn() && explicit {
		// On resume the hydrated row also contains the previous verdict. Only
		// the address being checked should override the stored inputs.
		inputs := providerInputs(lead)
		inputs["email"] = lead["email"]
		return inputs
	}
	if _, declarative := rs.p.Manifests[name]; declarative {
		return providerInputs(lead)
	}
	out := make(map[string]any, len(lead))
	for k, v := range lead {
		if k != contractInputsKey {
			out[k] = v
		}
	}
	return out
}

// buildReservation is the spend reservation (and therefore contract hash) for
// one provider call. The Python executor builds the same operation contract
// for declarative providers (enrichment.declarative_operation_contract).
func (rs *runState) buildReservation(name string, lead map[string]any, col column, rowIdentity string, exposure, cellLimit int64) spend.Reservation {
	ws, wb := rs.p.WorkspaceID, rs.p.WorkbookID
	inputs := rs.operationInputs(name, lead, col)
	return spend.Reservation{
		WorkspaceID: ws, WorkbookID: wb, RunID: rs.spendRunID(), RowIdentity: rowIdentity,
		ColumnID: col.ID, Provider: name, AttemptKey: spend.AttemptKey(ws, wb, rs.spendJobID(), rowIdentity, col.ID, name),
		ExposureMicroUSD: exposure, CellLimitMicroUSD: cellLimit,
		CostBasis: map[string]any{"kind": "catalog_estimate", "provider": name},
		Operation: map[string]any{"inputs": inputs, "column": col.cfg},
	}
}

// replaySettled returns the stored provider response of an already settled
// attempt (a crash-resume or retry pass) without calling the provider again.
func (rs *runState) replaySettled(ctx context.Context, id spend.Identity) (providerCall, error) {
	var stored []byte
	err := tenancy.InWorkspace(ctx, rs.deps.Pool, id.WorkspaceID, func(tx pgx.Tx) error {
		row, e := gen.New(tx).GetAttemptResult(ctx, gen.GetAttemptResultParams{
			ID: id.AttemptID, WorkspaceID: id.WorkspaceID, WorkbookID: id.WorkbookID, ContractHash: id.ContractHash})
		stored = row.Result
		if e == nil && row.Status != "settled" {
			e = errors.New("attempt is not settled")
		}
		return e
	})
	if err != nil {
		if a := abortErr(ctx, err); a != nil {
			return providerCall{}, a
		}
		return providerCall{kind: callException, text: truncRunes(err.Error(), maxErrorRunes)}, nil
	}
	v, err := canonjson.Decode(stored)
	if m, ok := v.(map[string]any); err == nil && ok {
		if resp, ok := m["result"].(map[string]any); ok {
			return providerCall{kind: callOK, resp: resp}, nil
		}
	}
	return providerCall{kind: callException, text: "stored settlement result is malformed"}, nil
}

// enrichCell ports the waterfall branch of enrich_cell. A non-nil error means
// the whole run must unwind (lease lost or job context cancelled); cell-local
// failures are persisted as error cells and returned as a failed outcome.
func (rs *runState) enrichCell(ctx context.Context, lead map[string]any, col column) (cellOutcome, error) {
	rowID, leadID := intOf(lead["__row_id"]), intOf(lead["id"])
	wb := rs.p.WorkbookID

	// _run_one_cell: ownership preflight in its own short transaction.
	if err := checkOwner(ctx, rs.deps.Pool, rs.claim, wb); err != nil {
		return cellOutcome{}, err
	}
	// A dependency error returns before Python's "running" broadcast.
	if derr := rs.dependencyError(lead, col); derr != "" {
		return rs.failDependent(ctx, lead, col, derr)
	}
	if out, done, err := rs.preRunGates(ctx, lead, col, rowID, leadID); done || err != nil {
		if err != nil {
			if a := abortErr(ctx, err); a != nil {
				return cellOutcome{}, a
			}
			rs.log.Error("cell gate failed", "col", col.ID, "row", rowID, "err", err)
			rs.persistCellFailure(ctx, col, rowID, leadID)
			return cellOutcome{Err: "cell_execution_failed"}, nil
		}
		return out, nil
	}
	// "running" is broadcast only: Python writes it in the same uncommitted
	// session that the result then overwrites.
	rs.publish(ctx, map[string]any{"type": "cell_update", "leadId": leadID, "rowId": rowID,
		"colId": col.ID, "status": "running", "value": nil})
	out, err := rs.safeWaterfall(ctx, lead, col, rowID, leadID)
	if err != nil {
		if a := abortErr(ctx, err); a != nil {
			return cellOutcome{}, a
		}
		rs.log.Error("cell crashed", "col", col.ID, "row", rowID, "err", err)
		rs.persistCellFailure(ctx, col, rowID, leadID)
		return cellOutcome{Err: "cell_execution_failed"}, nil
	}
	return out, nil
}

// safeWaterfall runs the waterfall and turns a panic into an ordinary cell
// error, so one bad cell cannot take the process (and every other tenant's
// job) down. The stack is logged; payload values and secrets are not.
func (rs *runState) safeWaterfall(ctx context.Context, lead map[string]any, col column, rowID, leadID int64) (out cellOutcome, err error) {
	defer func() {
		if r := recover(); r != nil {
			rs.log.Error("cell panicked", "col", col.ID, "row", rowID, "stack", string(debug.Stack()))
			out, err = cellOutcome{}, fmt.Errorf("panic: %v", r)
		}
	}()
	return rs.runCell(ctx, lead, col, rowID, leadID)
}

// persistCellFailure ports _run_one_cell's except path.
func (rs *runState) persistCellFailure(ctx context.Context, col column, rowID, leadID int64) {
	msg := "cell_execution_failed"
	err := tenancy.InWorkspace(ctx, rs.deps.Pool, rs.p.WorkspaceID, func(tx pgx.Tx) error {
		if err := fence(ctx, tx, rs.claim, rs.p.WorkbookID); err != nil {
			return err
		}
		return setEnrichment(ctx, tx, cellWrite{WorkspaceID: rs.p.WorkspaceID, WorkbookID: rs.p.WorkbookID,
			LeadID: int32(leadID), RowID: int32(rowID), ColumnID: col.ID, Status: "error", Error: &msg})
	})
	if err != nil {
		rs.log.Warn("could not persist cell failure; ownership or storage may have changed", "err", err)
	}
}

func (rs *runState) waterfall(ctx context.Context, lead map[string]any, col column, rowID, leadID int64) (cellOutcome, error) {
	ws, wb := rs.p.WorkspaceID, rs.p.WorkbookID
	target := col.target()
	configured, explicit := col.explicitChain()
	selectedVerification := col.isVerifyColumn() && explicit
	if col.isVerifyColumn() && rs.deps.Verify != nil && !explicit {
		return rs.verifyColumn(ctx, lead, col, rowID, leadID)
	}
	if selectedVerification {
		email := rs.verifyInput(lead, col)
		if email == "" {
			return rs.commitCell(ctx, col, rowID, leadID, cellResult{
				Err: reasonNoEmailToVerify, VerificationSelected: true, InvalidateIfEmailChanged: true,
				Meta: map[string]any{"verify": map[string]any{"status": "unknown", "email": ""}},
			})
		}
		providerInput := make(map[string]any, len(lead))
		for key, value := range lead {
			providerInput[key] = value
		}
		providerInput["email"] = email
		lead = providerInput
	}
	chain := configured
	if !explicit {
		chain = append([]string(nil), defaultWaterfalls[target]...)
	}
	authorized := append([]string(nil), chain...)
	rowIdentity := fmt.Sprintf("row:%d", rowID)
	if rowID == 0 {
		rowIdentity = fmt.Sprintf("lead:%d", leadID) // legacy lead-store row: Python's `lead:<id>`
	}

	var resultValue, resultProvider, resultError, emailConfidence, inconclusiveProvider string
	var resultConfidence float64

	// ── cost-aware ordering + budget ceiling ──
	var budgetRemaining *float64
	if err := tenancy.InWorkspace(ctx, rs.deps.Pool, ws, func(tx pgx.Tx) error {
		b, e := gen.New(tx).GetWorkbookBudget(ctx, gen.GetWorkbookBudgetParams{WorkbookID: wb, WorkspaceID: ws})
		if e != nil {
			return e
		}
		if ceil, _ := spend.Ceiling(b.BudgetMaxUsd); ceil > 0 {
			r := ceil - b.BudgetSpentUsd.Float64
			budgetRemaining = &r
		}
		return nil
	}); err != nil {
		return cellOutcome{}, err
	}
	usable, skipped, err := rs.pl.plan(ctx, rs.deps.Pool, ws, target, chain, explicit, budgetRemaining)
	if err != nil {
		return cellOutcome{}, err
	}
	var chainExposure int64
	seen := map[string]bool{}
	for _, p := range authorized {
		if seen[p] {
			continue
		}
		seen[p] = true
		e, err := spend.ExposureFromUSD(rs.pl.cost(p))
		if err != nil {
			return cellOutcome{}, err
		}
		chainExposure += e
	}
	// Providers already attempted for this cell in this run go first.
	var prior []string
	if err := tenancy.InWorkspace(ctx, rs.deps.Pool, ws, func(tx pgx.Tx) error {
		var e error
		prior, e = gen.New(tx).ListPriorAttemptProviders(ctx, gen.ListPriorAttemptProvidersParams{
			WorkspaceID: ws, WorkbookID: wb, RunID: rs.spendRunID(), RowIdentity: rowIdentity, ColumnID: col.ID})
		return e
	}); err != nil {
		return cellOutcome{}, err
	}
	inAuth := map[string]bool{}
	for _, p := range authorized {
		inAuth[p] = true
	}
	merged, dup := []string{}, map[string]bool{}
	for _, p := range append(filterIn(prior, inAuth), usable...) {
		if !dup[p] {
			dup[p] = true
			merged = append(merged, p)
		}
	}
	chain = merged
	if mp := rs.p.MaxProviders; mp > 0 && len(chain) > mp {
		chain = chain[:mp]
	}

	attempted := 0                  // provider_attempts entries of the Python cell
	var notes []attemptNote         // what each provider that produced nothing did (cell_metadata.attempts)
	causes := map[string][]string{} // classified causes of those failures -> providers
loop:
	for _, name := range chain {
		if err := rs.clientErr(); err != nil {
			return cellOutcome{}, err
		}
		if err := checkOwner(ctx, rs.deps.Pool, rs.claim, wb); err != nil {
			return cellOutcome{}, err
		}
		if ctx.Err() != nil {
			return cellOutcome{}, context.Cause(ctx)
		}
		if _, declarative := rs.p.Manifests[name]; !declarative && rs.legacy {
			rs.log.Warn("provider not found, skipping", "provider", name)
			skipped = append(skipped, skippedProvider{name, "unknown_provider"})
			continue
		}
		// A stored chain can name a provider that was removed from this build
		// (e.g. holehe): skip it, like any unknown provider, instead of failing
		// the run or stopping the waterfall before the later providers. A priced
		// provider with no runner keeps its own path (released spend, cell fails).
		if _, declarative := rs.p.Manifests[name]; !declarative && !rs.pl.paid(name) && !rs.registered(name) {
			rs.log.Warn("provider not found, skipping", "provider", name)
			skipped = append(skipped, skippedProvider{name, "unknown_provider"})
			continue
		}
		reserved := rs.pl.paid(name)
		if !reserved {
			// Synchronous runs get prices from the catalog but have no payload manifests.
			// Only a known free native verifier can run without a reservation.
			_, native := providers.Get(name)
			_, declarative := rs.p.Manifests[name]
			if !rs.pl.knownCost(name) || (selectedVerification && (declarative || !native)) {
				resultError = "provider_price_unknown"
				break
			}
		}
		var call providerCall
		if reserved {
			exposure, err := spend.ExposureFromUSD(rs.pl.cost(name))
			if err != nil {
				return cellOutcome{}, err
			}
			// Money moves only for calls that will really reach the network: a
			// missing key or a blocked URL is known before Reserve, so it never
			// creates an attempt or a budget hold (and never ends `uncertain`).
			if perr := rs.precheck(ctx, name, lead); perr != "" {
				call = providerCall{kind: callOK, resp: responseDict(name, providers.Output{Error: perr})}
			} else if call, err = rs.reservedCall(ctx, name, lead, col, target, rowIdentity, exposure, chainExposure); err != nil {
				return cellOutcome{}, err
			}
		} else {
			out, timedOut, rerr := rs.runProvider(ctx, name, lead, target)
			if ctx.Err() != nil {
				return cellOutcome{}, context.Cause(ctx)
			}
			switch {
			case errors.Is(rerr, provcall.ErrUnknownProvider):
				call = providerCall{kind: callUnknown}
			case errors.Is(rerr, provcall.ErrUnavailable), errors.Is(rerr, provcall.ErrUnauthorized):
				return cellOutcome{}, fmt.Errorf("workbook: provider %q: %w", name, rerr)
			case rerr != nil:
				call = providerCall{kind: callException, text: truncRunes(rerr.Error(), maxErrorRunes)}
			case timedOut:
				call = providerCall{kind: callTimeout}
			default:
				call = providerCall{kind: callOK, resp: responseDict(name, out)}
			}
		}

		// failed records a timeout/exception attempt; reserved calls stop the
		// waterfall as accounting_uncertain, free ones move to the next provider.
		stop := false
		failed := func(errText string) {
			resultError = errText
			attempted++
			if reserved {
				resultError = "accounting_uncertain"
				stop = true
			}
		}
		switch call.kind {
		case callReject, callInvalid:
			resultError = call.text
			break loop
		case callUnknown:
			rs.log.Warn("provider not found, skipping", "provider", name)
			skipped = append(skipped, skippedProvider{name, "unknown_provider"})
		case callTimeout:
			rs.log.Warn("provider timed out", "provider", name, "row", rowID)
			notes = append(notes, attemptNote{Provider: name, Outcome: "timeout"})
			failed("timeout")
		case callException:
			rs.log.Error("provider failed", "provider", name, "row", rowID, "err", call.text)
			notes = append(notes, attemptNote{Provider: name, Outcome: "error", Error: truncRunes(call.text, 120)})
			if c := classifyProviderError(call.text); c != "" {
				causes[c] = append(causes[c], name)
			}
			failed(call.text)
		case callOK:
			attempted++
			success, _ := call.resp["success"].(bool)
			fields, _ := call.resp["fields"].(map[string]any)
			perr, _ := call.resp["error"].(string)
			// MailScout reports an inconclusive SMTP reply without returning any fields.
			unknownSMTP := name == "mailscout" && perr == "smtp_unverified" && len(fields) == 0
			if selectedVerification && (success || unknownSMTP) {
				verdict, _ := fields[target].(string)
				if verdict == "" {
					email, _ := lead["email"].(string)
					verdict = selectedNativeVerifierVerdict(name, email, fields)
				}
				if !usableVerificationVerdict(verdict) {
					inconclusiveProvider = name
					notes = append(notes, attemptNote{Provider: name, Outcome: "miss"})
					continue
				}
				// Do not write back a native provider's alternate address or confidence.
				fields = map[string]any{target: verdict}
			}
			if success && len(fields) > 0 {
				if err := rs.writeBackFields(ctx, lead, fields, target, name); err != nil {
					return cellOutcome{}, err
				}
				if v, ok := fields[target]; ok && manifest.PyTruthy(v) && v != "N/A" {
					val, perr := cellScalar(v)
					if perr != nil {
						failed(truncRunes(perr.Error(), maxErrorRunes))
					} else {
						resultValue, resultProvider = val, name
						resultConfidence = rs.confidenceOf(name, call.resp)
						// The discovery method belongs to this address, not the lead or a prior attempt.
						if target == "email" && val != "" {
							emailConfidence, _ = fields["email_confidence"].(string)
						}
					}
				}
			}
			if resultValue != "" {
				break loop // waterfall: stop at first success
			}
			if perr != "" && perr != "no_data" {
				notes = append(notes, attemptNote{Provider: name, Outcome: "error", Error: truncRunes(perr, 120)})
				if c := classifyProviderError(perr); c != "" {
					causes[c] = append(causes[c], name)
				}
			} else if resultError == "" {
				notes = append(notes, attemptNote{Provider: name, Outcome: "miss"})
			}
		}
		if stop {
			break
		}
	}
	if resultValue == "" && resultError == "" && attempted == 0 {
		if len(authorized) == 0 {
			if explicit {
				resultError = "no_providers_selected"
			} else {
				resultError = "no_default_providers"
			}
		} else if len(skipped) > 0 {
			parts := make([]string, 0, len(skipped))
			for _, s := range skipped {
				parts = append(parts, fmt.Sprintf("%s (%s)", s.Provider, s.Reason))
			}
			allCooldown := true
			for _, s := range skipped {
				allCooldown = allCooldown && s.Reason == "cooldown"
			}
			resultError = truncRunes(coolingDownReason(parts, allCooldown), maxErrorRunes)
		}
	}
	if resultValue == "" && (resultError == "" || resultError == "no_data") {
		// Nothing produced a value: say why when the cause is known (a rate limit, no browser service).
		for _, cause := range []string{"rate_limited", "browser_unavailable"} {
			if ps := causes[cause]; len(ps) > 0 {
				resultError = truncRunes(failureReason(cause, ps), maxErrorRunes)
				break
			}
		}
	}
	if rs.claim == nil && rs.cell != nil && rs.cell.live && resultValue == "" && resultError == "attempt_not_dispatchable" {
		// The live queued run holds this attempt: report it, but never persist an error cell
		// the queued run's own result would then have to overwrite.
		return cellOutcome{Err: resultError}, nil
	}
	if resultValue == "" && resultError == "contract_conflict" && !selectedVerification {
		// A paid cell this job already finished must never be overwritten by a
		// contract conflict: keep the stored value and log it.
		if v, ok, err := rs.completeCellValue(ctx, rowID, col.ID); err != nil {
			return cellOutcome{}, err
		} else if ok {
			rs.log.Warn("contract conflict on an already complete cell; keeping the stored value", "col", col.ID, "row", rowID)
			return cellOutcome{Success: true, Value: v}, nil
		}
	}
	if resultValue == "" && (resultError == "" || resultError == "no_data") {
		if reason := emptyCellReason(notes); reason != "" {
			resultError = truncRunes(reason, maxErrorRunes)
		} else if inconclusiveProvider != "" {
			resultError = "email_inconclusive: the verification provider gave no clear answer"
		}
	}
	r := cellResult{Has: resultValue != "", Value: resultValue,
		Provider: resultProvider, Err: resultError, Skipped: skipped}
	if resultConfidence != 0 {
		r.Confidence = &resultConfidence
	}
	if selectedVerification && r.Has {
		r.VerificationSelected = true
		r.Meta = map[string]any{"verify": map[string]any{
			"status": resultValue, "confidence": resultConfidence,
			"source": resultProvider, "email": lead["email"],
		}}
	} else if selectedVerification {
		r.VerificationSelected, r.InvalidateIfEmailChanged = true, true
		r.Meta = map[string]any{"verify": map[string]any{
			"status": "unknown", "source": inconclusiveProvider, "email": lead["email"],
		}}
	}
	if v := rs.verifyEmailCell(ctx, col, resultValue); v != nil {
		r.Meta = map[string]any{"verify": v}
	}
	if emailConfidence != "" {
		if r.Meta == nil {
			r.Meta = map[string]any{}
		}
		r.Meta["email_confidence"] = emailConfidence
	}
	if resultValue == "" && hasNonMiss(notes) {
		// Only when something other than a plain miss happened: a cell where every provider simply found nothing
		// keeps the Python-parity shape (wbexec vectors).
		if r.Meta == nil {
			r.Meta = map[string]any{}
		}
		r.Meta["attempts"] = notes
	}
	return rs.commitCell(ctx, col, rowID, leadID, r)
}

// completeCellValue returns the stored value of a complete overlay cell.
func (rs *runState) completeCellValue(ctx context.Context, rowID int64, colID string) (string, bool, error) {
	var val string
	var found bool
	err := tenancy.InWorkspace(ctx, rs.deps.Pool, rs.p.WorkspaceID, func(tx pgx.Tx) error {
		rows, err := gen.New(tx).ListRowEnrichments(ctx, gen.ListRowEnrichmentsParams{
			WorkbookID: rs.p.WorkbookID, WorkspaceID: rs.p.WorkspaceID, RowIds: []int32{int32(rowID)}})
		if err != nil {
			return err
		}
		for _, r := range rows {
			enr, err := jsonObject(r.Enrichments)
			if err != nil {
				return err
			}
			if cell, ok := enr[colID].(map[string]any); ok && cell["status"] == "complete" {
				if s, ok := cell["value"].(string); ok && s != "" {
					val, found = s, true
				}
			}
		}
		return nil
	})
	return val, found, err
}

func filterIn(list []string, allowed map[string]bool) []string {
	var out []string
	for _, p := range list {
		if allowed[p] {
			out = append(out, p)
		}
	}
	return out
}

// cellScalar ports the scalar enforcement of the target value: JSON blobs
// become a short summary instead of being shown in a cell.
func cellScalar(v any) (string, error) {
	sv := manifest.PyStr(v)
	if !strings.HasPrefix(sv, "[{") && !strings.HasPrefix(sv, `{"`) {
		return sv, nil
	}
	var parsed any
	if err := json.Unmarshal([]byte(sv), &parsed); err != nil {
		return truncRunes(sv, 80), nil
	}
	list, ok := parsed.([]any)
	if !ok || len(list) == 0 {
		return truncRunes(sv, 80), nil
	}
	first, ok := list[0].(map[string]any)
	if !ok {
		return "", errors.New("structured value entries must be objects")
	}
	name := ""
	for _, k := range []string{"name", "email"} {
		if x, present := first[k]; present && manifest.PyTruthy(canonify(x)) {
			name = manifest.PyStr(canonify(x))
			break
		}
	}
	if name == "" {
		return fmt.Sprintf("%d results", len(list)), nil
	}
	if len(list) > 1 {
		return fmt.Sprintf("%s +%d more", name, len(list)-1), nil
	}
	return name, nil
}

// canonify maps encoding/json decoded values onto the shapes PyStr understands.
func canonify(v any) any {
	switch x := v.(type) {
	case float64:
		if x == float64(int64(x)) {
			return int64(x)
		}
	}
	return v
}

// cellResult is what a cell produced, before it is persisted.
type cellResult struct {
	Has      bool   // a result value exists (otherwise an error cell)
	Value    string // workbook_enrichments.value text
	Raw      any    // overlay/broadcast value when HasRaw (a non-string Python value)
	HasRaw   bool
	Provider string
	Err      string
	Skipped  []skippedProvider
	Meta     map[string]any // cell metadata (research, verify)
	// Confidence is the winning provider's confidence (waterfall only; nil = None).
	Confidence               *float64
	VerificationSelected     bool
	InvalidateIfEmailChanged bool
	// BroadcastProvider is the provider of the cell_update broadcast when no value was
	// produced (Python broadcasts result_provider either way); "" = the stored provider.
	BroadcastProvider string
}

// commitCell is the "Write results" tail of enrich_cell: one lease-fenced
// transaction for the overlay row and the workbook row mirror, then the result
// broadcast. Provider telemetry is the provider runner's job.
func (rs *runState) commitCell(ctx context.Context, col column, rowID, leadID int64, r cellResult) (cellOutcome, error) {
	ws, wb := rs.p.WorkspaceID, rs.p.WorkbookID
	w := cellWrite{WorkspaceID: ws, WorkbookID: wb, LeadID: int32(leadID), RowID: int32(rowID),
		ColumnID: col.ID, Skipped: r.Skipped, Meta: r.Meta,
		VerificationSelected: r.VerificationSelected, InvalidateIfEmailChanged: r.InvalidateIfEmailChanged}
	// Per-fact provenance (PROVENANCE_TRACKING_ENABLED): a produced, truthy value of a named provider.
	var prov *Provenance
	if rs.provenanceOn() && r.Has && r.Provider != "" && r.truthy() {
		p := ProvenanceFor(r.Provider, ProvenanceOpts{Confidence: r.Confidence}, rs.now())
		prov = &p
		w.Provenance = prov
	}
	var bErr any
	var bValue any
	if r.Has {
		value, provider := r.Value, r.Provider
		w.Status, w.Value, w.Provider = "complete", &value, &provider
		w.Raw, w.HasRaw = r.Raw, r.HasRaw
		bValue = value
		if r.HasRaw {
			bValue = r.Raw
		}
	} else {
		stored := r.Err
		if stored == "" {
			stored = "no_data"
		}
		w.Status, w.Error = "error", &stored
		if r.Err != "" {
			bErr = r.Err // Python broadcasts result_error, which may be None
		}
	}
	var change *rowChange
	var kept bool
	err := tenancy.InWorkspace(ctx, rs.deps.Pool, ws, func(tx pgx.Tx) (err error) {
		if err := fence(ctx, tx, rs.claim, wb); err != nil {
			return err
		}
		change, kept, err = setEnrichmentChange(ctx, tx, w)
		return err
	})
	if err != nil {
		return cellOutcome{}, err
	}
	if kept {
		// The cell keeps the value of an earlier run: report the failed attempt, publish no error over it.
		return cellOutcome{Err: r.Err}, nil
	}
	rs.queueChange(change)

	var bProvider any
	status := "error"
	if r.Has {
		bProvider, status = r.Provider, "complete"
	} else if r.BroadcastProvider != "" {
		bProvider = r.BroadcastProvider
	}
	var bProv, bVerify any
	if prov != nil {
		bProv = *prov
	}
	if v, ok := r.Meta["verify"].(map[string]any); ok {
		bVerify = v["status"]
	}
	var research any
	if m, ok := r.Meta["research"].(map[string]any); ok {
		research = m
	}
	msg := map[string]any{"type": "cell_update", "leadId": leadID, "rowId": rowID, "colId": col.ID,
		"value": bValue, "status": status, "provider": bProvider, "error": bErr,
		"research": research, "provenance": bProv, "verify_status": bVerify}
	out := cellOutcome{Success: r.Has, Value: r.Value, Provider: r.Provider, Err: r.Err, Research: research}
	out.VerifyStatus, _ = bVerify.(string)
	if confidence, ok := r.Meta["email_confidence"].(string); ok {
		msg["email_confidence"] = confidence
		out.EmailConfidence = confidence
	}
	rs.publish(ctx, msg)
	if r.HasRaw {
		out.Raw, out.HasRaw = r.Raw, true
	}
	return out, nil
}

// upstreamFailed ports `any(referencing_columns([col], failed) ...)`.
func (rs *runState) upstreamFailed(col column, failed []column) bool {
	for _, f := range failed {
		if len(colgraph.Referencing([]colgraph.Col{col.g}, f.g)) > 0 {
			return true
		}
	}
	return false
}

// dependencyError ports the dependency_error block of enrich_cell: cycle,
// then unavailable upstream value, then (overriding) ambiguous references.
func (rs *runState) dependencyError(lead map[string]any, col column) string {
	derr := ""
	if rs.cycleBlocked[col.ID] {
		derr = "dependency_cycle"
	} else if len(colgraph.UnavailableDeps(col.g, rs.allCols, lead)) > 0 {
		derr = "upstream_dependency_unavailable"
	}
	for _, ref := range colgraph.Refs(col.g) {
		if len(colgraph.ReferenceIndexes(manifest.PyStrip(ref), rs.allCols)) > 1 {
			derr = "ambiguous_column_reference"
			break
		}
	}
	return derr
}

// failDependent persists an error cell without calling any provider. Python
// writes it fenced and does not broadcast it.
func (rs *runState) failDependent(ctx context.Context, lead map[string]any, col column, msg string) (cellOutcome, error) {
	rowID, leadID := intOf(lead["__row_id"]), intOf(lead["id"])
	err := tenancy.InWorkspace(ctx, rs.deps.Pool, rs.p.WorkspaceID, func(tx pgx.Tx) error {
		if err := fence(ctx, tx, rs.claim, rs.p.WorkbookID); err != nil {
			return err
		}
		return setEnrichment(ctx, tx, cellWrite{WorkspaceID: rs.p.WorkspaceID, WorkbookID: rs.p.WorkbookID,
			LeadID: int32(leadID), RowID: int32(rowID), ColumnID: col.ID, Status: "error", Error: &msg})
	})
	if err != nil {
		if a := abortErr(ctx, err); a != nil {
			return cellOutcome{}, a
		}
		return cellOutcome{}, err
	}
	return cellOutcome{Err: msg}, nil
}

// truthy is `if result_value` over the produced value.
func (r cellResult) truthy() bool {
	if r.HasRaw {
		return manifest.PyTruthy(r.Raw)
	}
	return r.Value != ""
}

// confidenceOf is `result.confidence or provider.default_confidence` of the winning provider.
func (rs *runState) confidenceOf(name string, resp map[string]any) float64 {
	if c := asFloat(resp["confidence"]); c != 0 {
		return c
	}
	if m, ok := rs.p.Manifests[name]; ok {
		return m.DefaultConfidence
	}
	return 0
}
