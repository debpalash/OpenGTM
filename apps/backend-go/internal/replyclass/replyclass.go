// Package replyclass classifies an inbound human reply to one of our outreach
// emails with deterministic rules only (headers, subject patterns and keyword
// phrases). There is no model call: the same message always gets the same
// class, and the reason names the rule that fired so the decision is auditable.
package replyclass

import (
	"bytes"
	"encoding/base64"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"regexp"
	"strings"
	"unicode"
)

// Classes. Every inbound reply gets exactly one.
const (
	Interested    = "interested"
	NotNow        = "not_now"
	Unsubscribe   = "unsubscribe"
	OutOfOffice   = "out_of_office"
	WrongPerson   = "wrong_person"
	Other         = "other"
	maxBodyBytes  = 256 * 1024
	maxReplyRunes = 4000
)

// Result is the classification of one message.
type Result struct {
	Class  string
	Reason string   // the rule that fired, for the audit trail
	From   string   // the From address, lower-cased ("" when unparseable)
	RefIDs []string // In-Reply-To then References message ids, as written (angle brackets kept)
}

// IsHuman reports whether the class is a person's answer (everything but out_of_office).
func IsHuman(class string) bool { return class != OutOfOffice }

// Classify never fails: an unparseable message is Other with no references.
func Classify(raw []byte) Result {
	if len(raw) > maxBodyBytes*4 {
		raw = raw[:maxBodyBytes*4]
	}
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		return Result{Class: Other, Reason: "unparseable"}
	}
	res := Result{RefIDs: refIDs(msg.Header)}
	if a, err := mail.ParseAddress(msg.Header.Get("From")); err == nil {
		res.From = strings.ToLower(a.Address)
	}
	subject := decodeHeader(msg.Header.Get("Subject"))
	if reason := autoReplyReason(msg.Header, subject); reason != "" {
		res.Class, res.Reason = OutOfOffice, reason
		return res
	}
	body := foldText(newText(msg))
	text := foldText(subject) + "\n" + body
	for _, r := range rules {
		if r.re.MatchString(text) {
			res.Class, res.Reason = r.class, r.name
			return res
		}
	}
	res.Class, res.Reason = Other, "no_rule"
	return res
}

type rule struct {
	class, name string
	re          *regexp.Regexp
}

func mk(class, name string, patterns ...string) rule {
	return rule{class, name, regexp.MustCompile(`(?im)(?:` + strings.Join(patterns, "|") + `)`)}
}

// Order matters: an opt-out beats everything (the safe direction), a wrong-person
// note beats interest, and "not interested" is caught before "interested".
// All patterns run on accent-folded lower-case text.
var rules = []rule{
	mk(Unsubscribe, "unsubscribe_keyword",
		`\bunsubscri`, `\bun-subscri`, `\bremove me\b`, `\bremove my (?:email|address|name|details)\b`, `\btake me off\b`,
		`\bdelete (?:me|my (?:email|address|data|details))\b`, `\bopt(?:ing)?[ -]?out\b`, `\bdo not (?:contact|email|message|call) me\b`,
		`\bdon'?t (?:contact|email|message|call) me\b`, `\bstop (?:emailing|e-mailing|sending|contacting|messaging|writing|spamming)\b`,
		`\bstop (?:these|this|the|all|your) (?:emails?|e-mails?|messages?|mails?)\b`, `\bno more (?:emails?|e-mails?|messages?)\b`,
		`\bnever (?:contact|email|write to) me\b`, `^\s*(?:re: ?)?stop[.! ]*$`, `\bbe removed\b`, `\bremoved from\b`, `\bcease (?:and desist|contact|all communication)\b`,
		`\bremove (?:us|this address|this email)\b`, `\bremove from (?:your|the|this) (?:list|mailing)\b`, `\bgdpr\b.*\b(?:erase|delete|remove)\b`,
		// Spanish
		`\bdarme de baja\b`, `\bdarnos de baja\b`, `\bdesuscrib`, `\bdejen? de (?:escribir|enviar|contactar)`, `\bno me (?:escriban|contacten|envien|manden) mas\b`, `\bborrenme\b`, `\belimin(?:ar|en) mi (?:correo|direccion)\b`,
		// French
		`\bdesinscri`, `\bdesabonn`, `\bne plus recevoir\b`, `\bne me contactez plus\b`, `\bne m'?ecrivez plus\b`, `\bsupprimez mon (?:adresse|e-?mail|courriel)\b`, `\bretirez[- ]moi\b`,
		// German
		`\babmelden\b`, `\baustragen\b`, `\baus (?:dem|ihrem|ihrer|eurem) verteiler\b`, `\bnicht mehr (?:kontaktieren|anschreiben|schreiben)\b`, `\bkeine (?:weiteren )?(?:e-?mails?|nachrichten) mehr\b`, `\babbestellen\b`,
		// Portuguese
		`\bdescadastr`, `\bcancelar (?:minha )?(?:inscricao|assinatura)\b`, `\bremov(?:a|er|am) (?:meu|me)\b`, `\bnao (?:me )?(?:envie|enviem|contate|contatem) mais\b`, `\bpare de (?:me )?(?:enviar|escrever|contactar)`,
		// Italian
		`\bcancellami\b`, `\brimuovimi\b`, `\bdisiscriv`, `\bnon (?:contattarmi|scrivetemi|scrivermi) piu\b`, `\bcancella la mia iscrizione\b`,
		// Dutch / Swedish
		`\buitschrijven\b`, `\bverwijder mij\b`, `\bstop met mailen\b`, `\bavregistrera\b`, `\bta bort mig\b`,
	),
	mk(WrongPerson, "wrong_person_phrase",
		`\bwrong (?:person|contact|address|recipient|email|department)\b`, `\bnot the (?:right|correct|best) (?:person|contact)\b`,
		`\bno longer (?:works?|working|with|at|employed)\b`, `\b(?:has|have) left the (?:company|organi[sz]ation|firm)\b`, `\bleft the (?:company|organi[sz]ation|firm)\b`,
		`\bi (?:am|'m) not (?:the )?(?:person|one|responsible)\b`, `\bnot (?:my|our) (?:area|department|responsibility)\b`, `\bdoes not work here\b`, `\bplease (?:contact|reach out to|speak (?:to|with)) \S+@`, `\bnot involved in\b`,
		`\bya no trabaja\b`, `\bpersona equivocada\b`, `\bno soy (?:la persona|el responsable)\b`,
		`\bn'?est plus (?:dans|chez|au sein)\b`, `\bmauvaise personne\b`, `\bne travaille plus\b`,
		`\bfalsche[nr]? (?:person|ansprechpartner|adresse)\b`, `\bnicht (?:mehr )?(?:bei uns|im unternehmen|zustaendig)\b`, `\bist nicht mehr (?:bei|im)\b`,
		`\bnao trabalha mais\b`, `\bpessoa errada\b`, `\bnon lavora piu\b`, `\bpersona sbagliata\b`,
	),
	mk(NotNow, "not_now_phrase",
		`\bnot (?:right )?now\b`, `\bnot (?:at|for) (?:this|the) (?:time|moment|stage)\b`, `\bnot a good time\b`, `\bbad timing\b`, `\bwrong time\b`,
		`\bcircle back\b`, `\bcheck back\b`, `\b(?:reach|get) back (?:out )?to (?:me|us)\b`, `\bmaybe (?:later|next)\b`, `\blater (?:this|in the) (?:year|quarter)\b`,
		`\bnext (?:quarter|year|month|q[1-4])\b`, `\bin (?:a few|a couple of|\d+) (?:weeks|months)\b`, `\bon hold\b`, `\bno budget\b`, `\bbudget (?:freeze|is frozen)\b`, `\bput a pin in\b`, `\bfollow up (?:in|after|next)\b`,
		`\bahora no\b`, `\bmas adelante\b`, `\bmas tarde\b`, `\bel proximo (?:trimestre|ano|mes)\b`,
		`\bpas (?:pour )?(?:le moment|maintenant)\b`, `\bplus tard\b`, `\bprochain trimestre\b`,
		`\bjetzt nicht\b`, `\bgerade nicht\b`, `\bspaeter melden\b`, `\bnaechstes (?:quartal|jahr)\b`,
		`\bagora nao\b`, `\bmais tarde\b`, `\bora no\b`, `\bpiu avanti\b`,
	),
	mk(Other, "not_interested",
		`\bnot interested\b`, `\bno,? thanks?\b`, `\bno thank you\b`, `\bnot for us\b`, `\bnot a fit\b`, `\bnot looking\b`, `\bwe(?:'re| are) all set\b`, `\bpass on this\b`,
		`\bno me interesa\b`, `\bpas interesse\b`, `\bnicht interessiert\b`, `\bkein interesse\b`, `\bnao tenho interesse\b`, `\bnon sono interessat`,
	),
	mk(Interested, "interest_phrase",
		`\binterested\b`, `\bsounds (?:good|great|interesting)\b`, `\blet'?s (?:talk|chat|connect|schedule|set up|book|hop on)\b`, `\b(?:book|schedule|set up) (?:a|the) (?:call|meeting|demo|time)\b`,
		`\bsend (?:me )?(?:more )?(?:info|information|details|pricing|a deck|the deck|over)\b`, `\bmore (?:info|information|details)\b`, `\btell me more\b`, `\bwould love to\b`, `\bhappy to (?:chat|talk|connect|hop|jump)\b`,
		`\b(?:free|available|open) (?:on|this|next|tomorrow|for a)\b`, `\bwhat(?:'s| is) (?:the )?pricing\b`, `\bhow much\b`, `\bdemo\b`, `\bcalendly\b`, `\bgive me a call\b`, `\bcall me\b`, `\blooks? (?:great|good|interesting)\b`, `\bi(?:'d| would) like to\b`,
		`\bme interesa\b`, `\bmas informacion\b`, `\bagendemos\b`, `\binteresse\b`, `\binteressant\b`, `\bgern(?:e)? (?:sprechen|telefonieren|melden)\b`, `\binteresse[e]?\b`, `\bcela m'?interesse\b`, `\bje suis interesse\b`,
		`\bme interessa\b`, `\bmais informacoes\b`, `\bmi interessa\b`, `\bpiu informazioni\b`,
	),
}

var oooSubject = regexp.MustCompile(`(?i)(?:out of (?:the )?office|automatic reply|auto[- ]?reply|autoreply|auto[- ]?response|away from (?:my )?(?:desk|office|email)|on (?:annual )?(?:leave|vacation|holiday)|vacation (?:reply|notice|responder)|abwesenheit|abwesend|automatische antwort|automatische reactie|afwezig|absence|r[eé]ponse automatique|hors du bureau|fuera de (?:la )?oficina|respuesta autom[aá]tica|ausente|resposta autom[aá]tica|fora do escrit[oó]rio|risposta automatica|fuori ufficio|autosvar|fr[aå]nvarande)`)

func autoReplyReason(h mail.Header, subject string) string {
	if v := strings.ToLower(strings.TrimSpace(h.Get("Auto-Submitted"))); v != "" && v != "no" {
		return "header_auto_submitted"
	}
	if h.Get("X-Autoreply") != "" || h.Get("X-Autorespond") != "" || h.Get("X-Auto-Response-Suppress") != "" && strings.Contains(strings.ToLower(h.Get("X-Auto-Response-Suppress")), "autoreply") {
		return "header_x_autoreply"
	}
	switch strings.ToLower(strings.TrimSpace(h.Get("Precedence"))) {
	case "auto_reply", "auto-reply", "autoreply", "bulk", "junk":
		return "header_precedence"
	}
	if oooSubject.MatchString(subject) {
		return "subject_pattern"
	}
	return ""
}

var (
	idRE       = regexp.MustCompile(`<[^<>\s]+>`)
	quotedLine = regexp.MustCompile(`^\s*>`)
	wroteLine  = regexp.MustCompile(`(?i)^\s*(?:on .{5,120} wrote:?|le .{5,120} a [eé]crit\s*:?|am .{5,120} schrieb.*|el .{5,120} escribi[oó]:?|-{2,}\s*original message\s*-{2,}|_{5,}|from:\s.+)\s*$`)
	htmlTag    = regexp.MustCompile(`(?s)<(?:script|style)[^>]*>.*?</(?:script|style)>|<[^>]+>`)
	spaceRuns  = regexp.MustCompile(`[ \t\r\f\v]+`)
)

// refIDs lists In-Reply-To then References ids, most specific first. A bare
// (bracketless) In-Reply-To is kept as written.
func refIDs(h mail.Header) []string {
	var out []string
	seen := map[string]bool{}
	add := func(s string) {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	irt := strings.TrimSpace(h.Get("In-Reply-To"))
	if ids := idRE.FindAllString(irt, -1); len(ids) > 0 {
		for _, id := range ids {
			add(id)
		}
	} else if irt != "" && !strings.ContainsAny(irt, " \t") {
		add(irt)
	}
	refs := idRE.FindAllString(h.Get("References"), -1)
	for i := len(refs) - 1; i >= 0; i-- { // newest reference first
		add(refs[i])
	}
	if len(out) > 50 {
		out = out[:50]
	}
	return out
}

func decodeHeader(s string) string {
	d := new(mime.WordDecoder)
	if out, err := d.DecodeHeader(s); err == nil {
		return out
	}
	return s
}

// newText is the new (unquoted) text of the message: the text/plain part, or
// stripped text/html, with quoted lines and everything below an "On ... wrote:"
// marker removed, capped in length.
func newText(msg *mail.Message) string {
	body := readPart(msg.Header.Get("Content-Type"), msg.Header.Get("Content-Transfer-Encoding"), io.LimitReader(msg.Body, maxBodyBytes), 0)
	var kept []string
	for _, line := range strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n") {
		if wroteLine.MatchString(line) {
			break
		}
		if quotedLine.MatchString(line) {
			continue
		}
		kept = append(kept, line)
	}
	out := strings.Join(kept, "\n")
	if r := []rune(out); len(r) > maxReplyRunes {
		out = string(r[:maxReplyRunes])
	}
	return out
}

func readPart(ctype, cte string, r io.Reader, depth int) string {
	mt, params, err := mime.ParseMediaType(ctype)
	if err != nil {
		mt = "text/plain"
	}
	if strings.HasPrefix(mt, "multipart/") && depth < 4 && params["boundary"] != "" {
		mr := multipart.NewReader(r, params["boundary"])
		var plain, html string
		for {
			p, err := mr.NextPart()
			if err != nil {
				break
			}
			sub, _, _ := mime.ParseMediaType(p.Header.Get("Content-Type"))
			txt := readPart(p.Header.Get("Content-Type"), p.Header.Get("Content-Transfer-Encoding"), p, depth+1)
			switch {
			case sub == "text/plain" || sub == "":
				if plain == "" {
					plain = txt
				}
			case sub == "text/html":
				if html == "" {
					html = txt
				}
			case strings.HasPrefix(sub, "multipart/"):
				if plain == "" {
					plain = txt
				}
			}
		}
		if plain != "" {
			return plain
		}
		return html
	}
	if mt != "" && !strings.HasPrefix(mt, "text/") {
		return ""
	}
	var rd io.Reader = r
	switch strings.ToLower(strings.TrimSpace(cte)) {
	case "quoted-printable":
		rd = quotedprintable.NewReader(r)
	case "base64":
		rd = base64.NewDecoder(base64.StdEncoding, &stripWS{r})
	}
	b, _ := io.ReadAll(io.LimitReader(rd, maxBodyBytes))
	s := string(b)
	if mt == "text/html" {
		s = htmlTag.ReplaceAllString(s, " ")
	}
	return s
}

type stripWS struct{ r io.Reader }

func (s *stripWS) Read(p []byte) (int, error) {
	n, err := s.r.Read(p)
	j := 0
	for i := 0; i < n; i++ {
		if p[i] != '\r' && p[i] != '\n' && p[i] != ' ' && p[i] != '\t' {
			p[j] = p[i]
			j++
		}
	}
	return j, err
}

var accentFold = strings.NewReplacer(
	"á", "a", "à", "a", "â", "a", "ä", "ae", "ã", "a", "å", "a", "é", "e", "è", "e", "ê", "e", "ë", "e",
	"í", "i", "ì", "i", "î", "i", "ï", "i", "ó", "o", "ò", "o", "ô", "o", "ö", "oe", "õ", "o",
	"ú", "u", "ù", "u", "û", "u", "ü", "ue", "ñ", "n", "ç", "c", "ß", "ss", "’", "'", "‘", "'",
)

// foldText lower-cases, folds accents (so one pattern covers "désinscrire" and
// "desinscrire") and collapses runs of blanks. Newlines stay, for ^/$ rules.
func foldText(s string) string {
	s = accentFold.Replace(strings.ToLower(s))
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' {
			return ' '
		}
		return r
	}, s)
	return spaceRuns.ReplaceAllString(s, " ")
}
