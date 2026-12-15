package domain

import (
	"regexp"
	"slices"
	"strings"
)

type phrase struct {
	match  *regexp.Regexp
	source string
	fixed  int
}

var phraseField = regexp.MustCompile(`\{(\w+)\}`)
var phrases = func() []phrase {
	list := []phrase{}
	for es := range english {
		if !phraseField.MatchString(es) {
			continue
		}
		parts := phraseField.Split(es, -1)
		var pattern strings.Builder
		pattern.WriteString("(?s)^")
		length := 0
		for i, p := range parts {
			if i > 0 {
				pattern.WriteString("(.+?)")
			}
			pattern.WriteString(regexp.QuoteMeta(p))
			length += len(p)
		}
		pattern.WriteString("$")
		list = append(list, phrase{regexp.MustCompile(pattern.String()), es, length})
	}
	slices.SortFunc(list, func(a, b phrase) int {
		if a.fixed == b.fixed {
			return strings.Compare(a.source, b.source)
		}
		return b.fixed - a.fixed
	})
	return list
}()

func translatedTemplate(s string, words M) string {
	if s == "" || len(s) > 8192 {
		return s
	}
	for _, p := range phrases {
		values := p.match.FindStringSubmatch(s)
		if values == nil {
			continue
		}
		bindings := map[string]string{}
		ok := true
		for i, field := range phraseField.FindAllString(p.source, -1) {
			value := values[i+1]
			if t, yes := words[value].(string); yes {
				value = t
			}
			if old, seen := bindings[field]; seen && old != value {
				ok = false
				break
			}
			bindings[field] = value
		}
		if ok {
			return phraseField.ReplaceAllStringFunc(str(words[p.source]), func(k string) string { return bindings[k] })
		}
	}
	return s
}
func localizeFields(lang string, value any) {
	switch v := value.(type) {
	case []M, []any:
		for _, item := range arr(v) {
			localizeFields(lang, item)
		}
	case M:
		for k, item := range v {
			s, ok := item.(string)
			if !ok {
				localizeFields(lang, item)
				continue
			}
			switch k {
			case "error", "bagDropReview", "margin", "impact":
				v[k] = Translate(lang, s)
			case "label":
				head, tail, found := strings.Cut(s, " · ")
				v[k] = Translate(lang, head)
				if found {
					v[k] = str(v[k]) + " · " + tail
				}
			}
		}
	}
}
