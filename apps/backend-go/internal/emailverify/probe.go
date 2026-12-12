package emailverify

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/egress"
)

// dnsTimeout is the MX lookup lifetime (LEADGEN_SMTP_TIMEOUT default 6s).
const dnsTimeout = 6 * time.Second

// ResolveMX is resolve_mx: the highest-priority MX host (lowest preference,
// first listed on a tie, trailing dot stripped) or "" when there is none or the
// lookup failed. Hosts are remembered for an hour; misses for one minute.
func ResolveMX(ctx context.Context, d Deps, domain string) string {
	return lookupMX(ctx, d, domain).host
}

type mxAnswer struct {
	host string
	null bool // RFC 7505: the sole record is "0 .", not a missing or failed lookup.
}

func lookupMX(ctx context.Context, d Deps, domain string) mxAnswer {
	if domain == "" {
		return mxAnswer{}
	}
	m, now := d.memo(), d.now()
	m.mu.Lock()
	answer, ok := memoGet(m.mx, domain, now)
	m.mu.Unlock()
	if ok {
		return answer
	}
	lctx, cancel := context.WithTimeout(ctx, dnsTimeout)
	recs, err := d.Resolver.LookupMX(lctx, domain)
	cancel()
	if ctx.Err() != nil {
		return mxAnswer{} // a cancelled lookup says nothing about the domain
	}
	if err == nil && len(recs) > 0 {
		best := recs[0]
		for _, r := range recs[1:] {
			if r.Pref < best.Pref {
				best = r
			}
		}
		answer.host = strings.TrimRight(best.Host, ".")
		answer.null = len(recs) == 1 && best.Pref == 0 && best.Host == "."
	}
	ttl := cacheTTL
	if answer.host == "" {
		ttl = mxNegativeTTL
	}
	m.mu.Lock()
	memoPutTTL(m.mx, domain, answer, d.now(), ttl)
	m.mu.Unlock()
	return answer
}

// HasMX is has_mx.
func HasMX(ctx context.Context, d Deps, domain string) bool { return ResolveMX(ctx, d, domain) != "" }

// DomainProbe is DomainProbe: what one SMTP session learned about a domain.
// Results maps each candidate to true (accepted), false (hard reject) or nil
// (inconclusive: greylist, soft error, unreachable, catch-all).
type DomainProbe struct {
	Domain    string
	MXHost    string
	Reachable bool
	CatchAll  bool
	Results   map[string]*bool
	// Why is null_mx for explicit no-mail domains, otherwise where a probe stalled: no_mx, connect_failed,
	// connect_timeout, greeting_refused, helo_failed, mail_from_refused:<code>, catch_all_check_failed,
	// rcpt_soft:<code>, rcpt_disconnected, rcpt_error. Empty when every candidate got a verdict.
	Why string

	blocked error // egress refused the dial; ProbeSMTP reports it, the rest treat it as unknown
}

// Probe is the result of ProbeSMTP.
type Probe = DomainProbe

func boolPtr(b bool) *bool { return &b }

// ProbeDomain is probe_domain: ONE SMTP session to the domain's MX, a random
// RCPT first (catch-all calibration) then each candidate. It sends RCPT TO only
// and never any message data. A refused (private/rebinding) MX, an unreachable
// server or a timeout is "unknown", never a rejection. The error is non-nil
// only when ctx ends.
func ProbeDomain(ctx context.Context, d Deps, domain string, candidates []string) (DomainProbe, error) {
	p := DomainProbe{Domain: domain, Results: make(map[string]*bool, len(candidates))}
	for _, c := range candidates {
		p.Results[c] = nil
	}
	if d.SMTPDisabled {
		return p, nil
	}
	mx := lookupMX(ctx, d, domain)
	p.MXHost = mx.host
	if err := ctx.Err(); err != nil {
		return p, err
	}
	if mx.null {
		p.Why = "null_mx"
		for _, c := range candidates {
			p.Results[c] = boolPtr(false)
		}
		return p, nil
	}
	if p.MXHost == "" {
		p.Why = "no_mx"
		return p, nil
	}
	p = probeHost(ctx, d, p, candidates)
	return p, ctx.Err()
}

// ProbeSMTP probes one address against one named host (no MX lookup): the same
// conversation as ProbeDomain for [email]. The error is non-nil when ctx ends
// or the egress guard refused the host (errors.Is(err, egress.ErrBlocked)).
func ProbeSMTP(ctx context.Context, d Deps, host, email string) (Probe, error) {
	domain := email
	if i := strings.LastIndex(email, "@"); i >= 0 {
		domain = email[i+1:]
	}
	p := DomainProbe{Domain: domain, MXHost: host, Results: map[string]*bool{email: nil}}
	if d.SMTPDisabled {
		return p, nil
	}
	p = probeHost(ctx, d, p, []string{email})
	if err := ctx.Err(); err != nil {
		return p, err
	}
	return p, p.blocked
}

func probeHost(ctx context.Context, d Deps, p DomainProbe, candidates []string) DomainProbe {
	if d.NewSession == nil {
		return p
	}
	release, err := d.memo().acquire(ctx, strings.ToLower(p.MXHost))
	if err != nil {
		return p
	}
	defer release()
	ctx, cancel := context.WithTimeout(ctx, d.Timeout())
	defer cancel()
	sess := d.NewSession()
	defer func() {
		if err := sess.Quit(); err != nil {
			sess.Close()
		}
	}()
	if err := sess.Connect(ctx, p.MXHost, d.port()); err != nil {
		if errors.Is(err, ErrSMTP) {
			d.memo().conn.note(strings.ToLower(p.MXHost), true, d.now()) // it answered, with a refusal
		} else if !errors.Is(err, egress.ErrBlocked) {
			d.memo().conn.note(strings.ToLower(p.MXHost), false, d.now())
		}
		switch {
		case errors.Is(err, egress.ErrBlocked):
			p.blocked = fmt.Errorf("smtp probe of %q refused: %w", p.MXHost, err)
			p.Why = "egress_blocked"
		case errors.Is(err, ErrSMTP):
			p.Why = "greeting_refused"
		case isTimeout(err):
			p.Why = "connect_timeout"
		default:
			p.Why = "connect_failed"
		}
		return p
	}
	d.memo().conn.note(strings.ToLower(p.MXHost), true, d.now()) // a server answered: port 25 is reachable
	if err := sess.EhloOrHelo(d.helo()); err != nil {
		p.Why = "helo_failed"
		return p
	}
	if err := sess.Helo(d.helo()); err != nil {
		p.Why = "helo_failed"
		return p
	}
	code, err := sess.Mail(d.mailFrom())
	if err != nil || code >= 400 {
		p.Why = "mail_from_refused:" + strconv.Itoa(code)
		return p // MAIL FROM refused: cannot probe, leave unknown
	}
	p.Reachable = true

	m := d.memo()
	m.mu.Lock()
	catchAll, cached := memoGet(m.catchAll, p.Domain, d.now())
	m.mu.Unlock()
	if cached {
		p.CatchAll = catchAll
	} else {
		rcode, err := sess.Rcpt(d.randLocal() + "@" + p.Domain)
		if err != nil {
			p.Why = "catch_all_check_failed"
			return p
		}
		p.CatchAll = rcode < 400 // accepted an address that cannot exist
		m.mu.Lock()
		memoPut(m.catchAll, p.Domain, p.CatchAll, d.now())
		m.mu.Unlock()
	}
	if p.CatchAll {
		return p // individual checks are unreliable; results stay unknown
	}
	for _, email := range candidates {
		rcode, err := sess.Rcpt(email)
		switch {
		case errors.Is(err, ErrDisconnected):
			p.Why = "rcpt_disconnected"
			return p
		case errors.Is(err, ErrSMTP):
			p.Results[email] = nil
			p.Why = "rcpt_error"
			continue
		case err != nil:
			p.Why = "rcpt_error"
			return p // transport failure: abort, keep what we have
		}
		switch {
		case rcode < 400:
			p.Results[email] = boolPtr(true)
		case rcode == 550 || rcode == 551 || rcode == 553 || rcode == 554:
			p.Results[email] = boolPtr(false)
		default:
			p.Results[email] = nil // soft/greylist/other 5xx: unknown
			p.Why = "rcpt_soft:" + strconv.Itoa(rcode)
		}
	}
	return p
}

// EmailCheck is email_verify.VerifyResult (the older single-address verdict
// used by the pattern path).
type EmailCheck struct {
	Email          string
	Confidence     string // smtp_verified | pattern | generic | "" (none)
	Deliverable    *bool
	CatchAll       bool
	Reachable      bool
	Classification *Classification
}

// VerifyEmail is email_verify.verify_email: classify then SMTP-probe one address.
func VerifyEmail(ctx context.Context, d Deps, email string) (EmailCheck, error) {
	cls := Classify(email)
	if !cls.ValidSyntax {
		return EmailCheck{Email: email, Classification: &cls}, nil
	}
	p, err := ProbeDomain(ctx, d, cls.Domain, []string{cls.Email})
	if err != nil {
		return EmailCheck{}, err
	}
	deliverable := p.Results[cls.Email]
	var conf string
	switch {
	case deliverable != nil && *deliverable:
		conf = "smtp_verified"
	case p.CatchAll || deliverable == nil:
		conf = "pattern"
		if cls.IsRole {
			conf = "generic"
		}
	}
	out := EmailCheck{Confidence: conf, Deliverable: deliverable, CatchAll: p.CatchAll, Reachable: p.Reachable, Classification: &cls}
	if conf != "" {
		out.Email = email
	}
	return out, nil
}

// PickBestEmail is pick_best_email: probe the pattern candidates for ONE domain
// in a single session and return the first deliverable one.
func PickBestEmail(ctx context.Context, d Deps, candidates []string) (EmailCheck, error) {
	var cs []string
	for _, c := range candidates {
		if c != "" && strings.Contains(c, "@") {
			cs = append(cs, c)
		}
	}
	if len(cs) == 0 {
		return EmailCheck{}, nil
	}
	parts := strings.Split(cs[0], "@")
	domain := parts[1]
	p, err := ProbeDomain(ctx, d, domain, cs)
	if err != nil {
		return EmailCheck{}, err
	}
	if p.Why == "null_mx" {
		return EmailCheck{Deliverable: boolPtr(false)}, nil
	}
	for _, c := range cs {
		if r := p.Results[c]; r != nil && *r {
			cls := Classify(c)
			return EmailCheck{Email: c, Confidence: "smtp_verified", Deliverable: boolPtr(true), Reachable: p.Reachable, Classification: &cls}, nil
		}
	}
	allUnknown := true
	for _, r := range p.Results {
		if r != nil {
			allUnknown = false
		}
	}
	if p.CatchAll || !p.Reachable || allUnknown {
		if HasMX(ctx, d, domain) {
			cls := Classify(cs[0])
			return EmailCheck{Email: cs[0], Confidence: "pattern", CatchAll: p.CatchAll, Reachable: p.Reachable, Classification: &cls}, nil
		}
		return EmailCheck{CatchAll: p.CatchAll, Reachable: p.Reachable}, nil
	}
	return EmailCheck{Deliverable: boolPtr(false), Reachable: p.Reachable}, nil
}

func isTimeout(err error) bool {
	var ne net.Error
	return errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout())
}
