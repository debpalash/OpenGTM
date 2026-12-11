package outreachinbound

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/outreachstore"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/replyclass"
)

// ledgerKind is the inbound ledger kind of a classified reply ("reply_" + class,
// at most 19 of the column's 20 characters).
func ledgerKind(class string) string { return "reply_" + class }

// idCandidates is an id as written and without its angle brackets: sends may
// store either form.
func idCandidates(id string) []string {
	id = stripNUL(id)
	if t := strings.Trim(id, "<>"); t != id {
		return []string{id, t}
	}
	return []string{id}
}

// replySend finds our send a reply answers: the first In-Reply-To / References id
// that names one of OUR sends in this workspace.
func replySend(ctx context.Context, tx pgx.Tx, wsID string, ids []string) (*outreachstore.SendRef, error) {
	for _, id := range ids {
		for _, cand := range idCandidates(id) {
			send, err := outreachstore.GetSendByMessageID(ctx, tx, wsID, cand)
			if err != nil {
				return nil, fmt.Errorf("outreachinbound: match reply: %w", err)
			}
			if send != nil {
				return send, nil
			}
		}
	}
	return nil, nil
}

// processReply handles a human reply (or auto-reply) to one of our sends. It
// reports handled=false when the message does not cite one of our sends, and the
// caller then records it as unknown as before. The ledger row and the effects
// share the transaction and the effects run only for a new ledger row, so
// processing the same message twice changes nothing.
func processReply(ctx context.Context, tx pgx.Tx, wsID, uidValidity, uid, srcMID string, raw []byte) (bool, error) {
	res := replyclass.Classify(raw)
	send, err := replySend(ctx, tx, wsID, res.RefIDs)
	if err != nil || send == nil {
		return false, err
	}
	sendID := send.ID
	created, err := outreachstore.RecordInboundProcessed(ctx, tx, outreachstore.InboundIn{
		WorkspaceID: wsID, IMAPUID: uid, UIDValidity: uidValidity, SourceMessageID: srcMID,
		MatchedSendID: &sendID, Kind: ledgerKind(res.Class), Recipient: stripNUL(send.ToEmail), Diagnostic: res.Reason,
	})
	if err != nil || !created {
		return true, err
	}
	a := outreachstore.ReplyApply{WorkspaceID: wsID, SendID: sendID, ToEmail: send.ToEmail, FromEmail: stripNUL(res.From),
		Class: res.Class, Source: "reply"}
	if send.EnrollmentID != nil {
		e := int(*send.EnrollmentID)
		a.EnrollmentID = &e
	}
	if send.LeadID != nil {
		l := int(*send.LeadID)
		a.LeadID = &l
	}
	return true, outreachstore.ApplyReply(ctx, tx, a)
}

// replyOwner is the workspace owning the first In-Reply-To / References id that
// names one of our sends ("" when none does).
func replyOwner(ctx context.Context, lookup func(string) (string, error), raw []byte) (string, error) {
	for _, id := range replyclass.Classify(raw).RefIDs {
		for _, cand := range idCandidates(id) {
			ws, err := lookup(cand)
			if err != nil || ws != "" {
				return ws, err
			}
		}
	}
	return "", nil
}
