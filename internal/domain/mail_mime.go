package domain

import (
	"bytes"
	"encoding/json"
	"io"
	"net/mail"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/emersion/go-message"
	_ "github.com/emersion/go-message/charset"
	"golang.org/x/net/html"
)

const maxMail = 4 << 20
const maxMailText = 24000
const badMIME = "No se pudo leer el formato MIME del correo."

var (
	mailAlias   = regexp.MustCompile(`(?i)tp-[0-9a-f]{40}@[a-z0-9.-]+`)
	mailAddress = regexp.MustCompile("^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)+$")
	mailMarker  = regexp.MustCompile(`(?i)^(?:(?:fw|fwd|rv|re):\s*)*\[trippanel (precio|asiento)\]`)
	mailReply   = regexp.MustCompile(`(?i)^(?:fw|fwd|rv|re)\s*:`)
)

type mailFile struct {
	ext, name, sha string
	content        []byte
}

type incomingMail struct {
	sender, subject, body, alert, messageID, fullHash string
	lfHash, crlfHash                                  string
	complete, plainOnly, forwarded                    bool
	files                                             []mailFile
}

func exposedMailText(input string) string {
	tok := html.NewTokenizer(strings.NewReader(input))
	var out strings.Builder
	hidden := 0
	for {
		switch tok.Next() {
		case html.ErrorToken:
			return out.String()
		case html.StartTagToken, html.SelfClosingTagToken:
			tag, _ := tok.TagName()
			switch string(tag) {
			case "head", "script", "style":
				hidden++
			case "br", "div", "p", "tr", "li":
				if hidden == 0 {
					out.WriteByte('\n')
				}
			}
		case html.EndTagToken:
			tag, _ := tok.TagName()
			switch string(tag) {
			case "head", "script", "style":
				if hidden > 0 {
					hidden--
				}
			case "td", "th":
				if hidden == 0 {
					out.WriteByte(' ')
				}
			}
		case html.TextToken:
			if hidden == 0 {
				out.Write(tok.Text())
			}
		}
	}
}

func cleanMail(s string, n int) string {
	s = strings.TrimSpace(mailAlias.ReplaceAllString(s, "[dirección de reenvío]"))
	if utf8.RuneCountInString(s) > n {
		return string([]rune(s)[:n])
	}
	return s
}

type mailContent struct {
	from, subject, messageID, plain, htmlText string
	single                                    bool
	files                                     []mailFile
}

func readMailEntity(e *message.Entity, err error) *message.Entity {
	if e == nil || err != nil && !message.IsUnknownCharset(err) {
		fail(422, badMIME)
	}
	return e
}

func parseMail(raw []byte) incomingMail {
	if len(raw) == 0 || len(raw) > maxMail {
		fail(413, "El correo debe ocupar como máximo 4 MiB.")
	}
	outer := readMailEntity(message.Read(bytes.NewReader(raw)))
	if outer.Header.Len() == 0 {
		fail(422, "Se necesita un mensaje de correo en formato EML.")
	}
	var bodies []*mailContent
	count := 0
	var read func(*message.Entity, *mailContent)
	read = func(e *message.Entity, body *mailContent) {
		count++
		if count > 100 {
			fail(422, "Demasiadas partes MIME.")
		}
		ct, params, _ := e.Header.ContentType()
		if body == nil {
			body = &mailContent{}
			bodies = append(bodies, body)
			body.from, _ = e.Header.Text("From")
			body.subject, _ = e.Header.Text("Subject")
			body.messageID, _ = e.Header.Text("Message-ID")
			body.single = ct == "text/plain" && len(e.Header.Values("From")) == 1 && len(e.Header.Values("Subject")) == 1
		}
		if ct == "message/rfc822" {
			read(readMailEntity(message.Read(e.Body)), nil)
			return
		}
		if mp := e.MultipartReader(); mp != nil {
			defer mp.Close()
			for {
				part, err := mp.NextPart()
				if err == io.EOF {
					break
				}
				read(readMailEntity(part, err), body)
			}
			return
		}
		content, err := io.ReadAll(io.LimitReader(e.Body, 2*maxMail+1))
		if err != nil || len(content) > 2*maxMail {
			fail(422, badMIME)
		}
		disp, paramsDisp, _ := e.Header.ContentDisposition()
		if disp != "attachment" && (ct == "text/plain" || ct == "text/html") {
			text := strings.ToValidUTF8(string(content), "�")
			if ct == "text/plain" && body.plain == "" {
				body.plain = text
			}
			if ct == "text/html" && body.htmlText == "" {
				body.htmlText = exposedMailText(text)
			}
		}
		name := paramsDisp["filename"]
		if name == "" {
			name = params["name"]
		}
		if disp == "inline" && name == "" || len(content) == 0 {
			return
		}
		for ext, mime := range documentTypes {
			if ct != mime {
				continue
			}
			if len(body.files) >= 10 {
				fail(422, "Se admiten hasta diez billetes por correo.")
			}
			if documentFormat(content) != ext {
				fail(422, "El tipo del adjunto no coincide con su contenido.")
			}
			if name == "" {
				name = "billete." + ext
			}
			body.files = append(body.files, mailFile{ext, cleanMail(path.Base(strings.ReplaceAll(name, "\\", "/")), 160), digest(string(content)), content})
		}
	}
	read(outer, nil)
	b := bodies[0]
	if len(bodies) == 2 {
		b = bodies[1]
	}
	full := strings.TrimSpace(b.plain)
	if full == "" {
		full = strings.TrimSpace(b.htmlText)
	}
	m := incomingMail{subject: cleanMail(b.subject, 240), body: cleanMail(full, maxMailText), files: b.files, fullHash: digest(full),
		messageID: cleanMail(b.messageID, 300), complete: utf8.RuneCountInString(full) <= maxMailText && utf8.RuneCountInString(b.subject) <= 240,
		plainOnly: b.single && count == 1, forwarded: len(bodies) > 1 || mailReply.MatchString(strings.TrimSpace(b.subject))}
	// Some mail clients convert CRLF to LF when saving the same EML.
	// Compare the full content, including text beyond the display limit.
	lf := strings.ReplaceAll(full, "\r\n", "\n")
	m.lfHash = digest(lf)
	m.crlfHash = digest(strings.ReplaceAll(lf, "\n", "\r\n"))
	if addresses, err := mail.ParseAddressList(b.from); err == nil && len(addresses) == 1 {
		sender := strings.ToLower(addresses[0].Address)
		if mailAddress.MatchString(sender) && !mailAlias.MatchString(sender) {
			m.sender = sender
		}
	}
	if m.body == "" && len(m.files) == 0 {
		fail(422, "El correo no contiene texto ni billetes compatibles.")
	}
	for _, subject := range []string{bodies[0].subject, m.subject} {
		if marker := mailMarker.FindStringSubmatch(strings.TrimSpace(subject)); len(marker) > 0 {
			m.alert = map[string]string{"precio": "price-alert", "asiento": "seat-alert"}[strings.ToLower(marker[1])]
			break
		}
	}
	return m
}

// Preserve receipt identifiers across upgrades, including UTF-8 subjects.
func (m incomingMail) fingerprint() string {
	quote := func(s string) string {
		var b bytes.Buffer
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false)
		check(enc.Encode(s))
		return strings.TrimSpace(b.String())
	}
	files := []string{}
	for _, f := range m.files {
		files = append(files, quote(f.sha))
	}
	slices.Sort(files)
	return digest("[" + quote(m.sender) + ", " + quote(m.subject) + ", " + quote(m.fullHash) + ", [" + strings.Join(files, ", ") + "]]")
}
