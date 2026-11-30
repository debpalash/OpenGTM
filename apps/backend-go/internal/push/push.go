// Package push sends opt-in phone notifications through the operator's own Firebase (Android) and Apple
// (iOS) credentials. Delivery is best effort: a notification is a hint to open the app, which then loads
// the record over the authenticated API. Payloads carry no record content unless the device asked for it.
package push

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"
)

// Event kinds a device can subscribe to. The same list is the CHECK constraint on push_devices.events.
const (
	EventRunCompleted = "run.completed"
	EventRunFailed    = "run.failed"
	EventDraftReview  = "draft.review"
)

// Events lists every event kind in the order the API reports them.
var Events = []string{EventRunCompleted, EventRunFailed, EventDraftReview}

// KnownEvent reports whether kind is an event a device may subscribe to.
func KnownEvent(kind string) bool {
	for _, e := range Events {
		if e == kind {
			return true
		}
	}
	return false
}

// Device platforms.
const (
	PlatformAndroid = "android"
	PlatformIOS     = "ios"
)

// AndroidChannel is the notification channel the phone app creates.
const AndroidChannel = "opengtm-activity"

// ErrUnregistered means the provider no longer knows the device token: the app was uninstalled, signed out,
// or the token rotated. The device row is deleted.
var ErrUnregistered = errors.New("push: device token is no longer registered")

// Message is one notification for one device.
type Message struct {
	Token       string
	Title, Body string
	// Data reaches the app when the notification is opened. String values only (an FCM requirement).
	Data map[string]string
	// CollapseKey lets a newer notification about the same subject replace an undelivered one.
	CollapseKey string
}

// Provider delivers a message to one platform's push service.
type Provider interface {
	Send(ctx context.Context, m Message) error
}

// Event is something worth a notification in one workspace.
type Event struct {
	Kind string // EventRunCompleted, EventRunFailed or EventDraftReview
	// Path is the in-app route the notification opens ("/agents/<job id>", "/outreach?draft=<id>").
	Path string
	// CollapseKey groups notifications about the same subject; empty uses Kind.
	CollapseKey string
	// Detail names the subject (the run's query, the draft's recipient). Only devices registered with
	// show_details receive it: it appears on the lock screen.
	Detail string
}

// Title is the title of every notification.
const Title = "OpenGTM"

const maxDetailRunes = 80

var genericBody = map[string]string{
	EventRunCompleted: "A run finished.",
	EventRunFailed:    "A run failed.",
	EventDraftReview:  "A draft is ready for review.",
}

var detailPrefix = map[string]string{
	EventRunCompleted: "Run finished: ",
	EventRunFailed:    "Run failed: ",
	EventDraftReview:  "Draft ready for review: ",
}

// body is the notification text: generic unless the device opted in to details and the event has one.
func body(e Event, showDetails bool) string {
	detail := strings.Join(strings.Fields(e.Detail), " ")
	if !showDetails || detail == "" {
		return genericBody[e.Kind]
	}
	if utf8.RuneCountInString(detail) > maxDetailRunes {
		detail = string([]rune(detail)[:maxDetailRunes-1]) + "…"
	}
	return detailPrefix[e.Kind] + detail
}

// messageFor builds the message one device receives for e.
func messageFor(e Event, workspaceID string, d Device) Message {
	ck := e.CollapseKey
	if ck == "" {
		ck = e.Kind
	}
	return Message{
		Token: d.Token, Title: Title, Body: body(e, d.ShowDetails), CollapseKey: ck,
		Data: map[string]string{"event": e.Kind, "path": e.Path, "workspace": workspaceID, "server": d.Origin},
	}
}
