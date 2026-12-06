package replyclass

import (
	"reflect"
	"strings"
	"testing"
)

func msg(headers, body string) []byte {
	return []byte(strings.ReplaceAll("From: Alex Doe <alex@acme-test.example>\nTo: sales@sender.example\nIn-Reply-To: <out-1@sender.example>\n"+headers+"\n\n"+body+"\n", "\n", "\r\n"))
}

func TestClassify(t *testing.T) {
	quoted := "\n\nOn Mon, 2 Mar 2026 at 10:00, Sam <sales@sender.example> wrote:\n> Hi Alex, want to see a demo? You can unsubscribe at any time.\n> We would love to chat about pricing."
	cases := []struct {
		name, headers, body, want string
	}{
		{"interested plain", "Subject: Re: Quick question", "Sounds good, can we book a call next Tuesday?" + quoted, Interested},
		{"interested pricing", "Subject: Re: Quick question", "Send me more info and pricing please.", Interested},
		{"interested spanish", "Subject: Re: Hola", "Me interesa, ¿podemos hablar mañana?", Interested},
		{"interested german", "Subject: AW: Anfrage", "Das klingt interessant, gerne sprechen wir diese Woche.", Interested},
		{"not now", "Subject: Re: Quick question", "Thanks, but not now. Circle back next quarter." + quoted, NotNow},
		{"not now french", "Subject: Re: Question", "Pas pour le moment, merci.", NotNow},
		{"not now spanish", "Subject: Re: Hola", "Ahora no, quizá más adelante.", NotNow},
		{"not interested is other", "Subject: Re: Quick question", "Not interested, thanks.", Other},
		{"other bare", "Subject: Re: Quick question", "Who is this?", Other},
		{"unsubscribe keyword", "Subject: Re: Quick question", "Please unsubscribe me from this list." + quoted, Unsubscribe},
		{"unsubscribe remove me", "Subject: Re: Quick question", "Remove me.", Unsubscribe},
		{"unsubscribe stop only", "Subject: Re: Quick question", "STOP", Unsubscribe},
		{"unsubscribe stop emailing", "Subject: Re: Quick question", "Stop emailing me, I am not interested.", Unsubscribe},
		{"unsubscribe beats interested quote", "Subject: Re: Quick question", "Take me off your list." + quoted, Unsubscribe},
		{"unsubscribe spanish", "Subject: Re: Hola", "Por favor, quiero darme de baja.", Unsubscribe},
		{"unsubscribe french accents", "Subject: Re: Bonjour", "Merci de me désinscrire, je ne veux plus rien recevoir.", Unsubscribe},
		{"unsubscribe german", "Subject: AW: Anfrage", "Bitte nehmen Sie mich aus dem Verteiler.", Unsubscribe},
		{"unsubscribe portuguese", "Subject: Re: Ola", "Por favor, pare de me enviar emails.", Unsubscribe},
		{"unsubscribe italian", "Subject: Re: Ciao", "Per favore cancellami dalla lista.", Unsubscribe},
		{"unsubscribe in subject", "Subject: Unsubscribe", "thanks", Unsubscribe},
		{"stop by is not unsubscribe", "Subject: Re: Quick question", "Happy to stop by your booth next week.", Other},
		{"wrong person", "Subject: Re: Quick question", "I'm not the right person for this. Try our CTO." + quoted, WrongPerson},
		{"left company", "Subject: Re: Quick question", "Alex has left the company.", WrongPerson},
		{"wrong person spanish", "Subject: Re: Hola", "Ya no trabaja aquí.", WrongPerson},
		{"wrong person and remove me", "Subject: Re: Quick question", "Wrong person, remove me.", Unsubscribe},
		{"ooo subject", "Subject: Out of Office: Quick question", "I am away until the 14th.", OutOfOffice},
		{"ooo german subject", "Subject: Automatische Antwort: Anfrage", "Ich bin bis zum 14. abwesend.", OutOfOffice},
		{"ooo spanish subject", "Subject: Respuesta automática: Hola", "Estoy fuera de la oficina.", OutOfOffice},
		{"ooo auto-submitted header", "Subject: Re: Quick question\nAuto-Submitted: auto-replied", "Thanks for your message.", OutOfOffice},
		{"auto-submitted no is human", "Subject: Re: Quick question\nAuto-Submitted: no", "Sounds good, let's talk.", Interested},
		{"ooo x-autoreply header", "Subject: Re: Quick question\nX-Autoreply: yes", "I will respond soon.", OutOfOffice},
		{"ooo precedence", "Subject: Re: Quick question\nPrecedence: auto_reply", "Back Monday.", OutOfOffice},
		{"ooo with unsubscribe footer stays ooo", "Subject: Automatic reply: Hi\nAuto-Submitted: auto-generated", "Out until Monday. To unsubscribe from our newsletter click here.", OutOfOffice},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := Classify(msg(c.headers, c.body))
			if got.Class != c.want {
				t.Fatalf("class %q (%s), want %q", got.Class, got.Reason, c.want)
			}
			if got.Reason == "" {
				t.Fatal("empty reason")
			}
		})
	}
}

func TestClassifyMIME(t *testing.T) {
	t.Run("multipart quoted-printable", func(t *testing.T) {
		raw := msg("Subject: Re: Hi\nMIME-Version: 1.0\nContent-Type: multipart/alternative; boundary=BND",
			"--BND\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: quoted-printable\n\nMerci de me d=C3=A9sinscrire.\n--BND\nContent-Type: text/html\n\n<p>Merci</p>\n--BND--")
		if got := Classify(raw); got.Class != Unsubscribe {
			t.Fatalf("%+v", got)
		}
	})
	t.Run("html only", func(t *testing.T) {
		raw := msg("Subject: Re: Hi\nContent-Type: text/html", "<div>Sounds <b>great</b>, let's talk.</div>")
		if got := Classify(raw); got.Class != Interested {
			t.Fatalf("%+v", got)
		}
	})
	t.Run("base64", func(t *testing.T) {
		raw := msg("Subject: Re: Hi\nContent-Type: text/plain\nContent-Transfer-Encoding: base64", "UmVtb3ZlIG1lLg==")
		if got := Classify(raw); got.Class != Unsubscribe {
			t.Fatalf("%+v", got)
		}
	})
	t.Run("garbage", func(t *testing.T) {
		if got := Classify([]byte("\x00\x01not mail")); got.Class != Other {
			t.Fatalf("%+v", got)
		}
	})
}

func TestRefsAndFrom(t *testing.T) {
	raw := []byte("From: \"Alex Doe\" <Alex@Acme-Test.example>\r\nIn-Reply-To: <b@sender.example>\r\nReferences: <a@sender.example> <b@sender.example>\r\nSubject: Re: x\r\n\r\nhello\r\n")
	got := Classify(raw)
	if got.From != "alex@acme-test.example" {
		t.Fatalf("from %q", got.From)
	}
	if want := []string{"<b@sender.example>", "<a@sender.example>"}; !reflect.DeepEqual(got.RefIDs, want) {
		t.Fatalf("refs %v", got.RefIDs)
	}
}
