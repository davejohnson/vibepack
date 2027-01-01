package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"strings"
)

// OMap is a JSON object that remembers the order of its keys, so a file we
// read and write back keeps the layout its owner gave it.
type OMap struct {
	keys []string
	m    map[string]any
}

func NewOMap() *OMap { return &OMap{m: map[string]any{}} }

func (o *OMap) Get(key string) (any, bool) {
	v, ok := o.m[key]
	return v, ok
}

func (o *OMap) Has(key string) bool {
	_, ok := o.m[key]
	return ok
}

func (o *OMap) Set(key string, value any) {
	if _, ok := o.m[key]; !ok {
		o.keys = append(o.keys, key)
	}
	o.m[key] = value
}

func (o *OMap) Delete(key string) {
	if _, ok := o.m[key]; !ok {
		return
	}
	delete(o.m, key)
	for i, k := range o.keys {
		if k == key {
			o.keys = append(o.keys[:i:i], o.keys[i+1:]...)
			break
		}
	}
}

func (o *OMap) Keys() []string { return append([]string(nil), o.keys...) }

func (o *OMap) Len() int { return len(o.keys) }

// GetMap returns the object stored under key, or nil when it is absent or not an object.
func (o *OMap) GetMap(key string) *OMap {
	v, _ := o.m[key].(*OMap)
	return v
}

// GetString returns the string stored under key, or "" when it is absent or not a string.
func (o *OMap) GetString(key string) string {
	v, _ := o.m[key].(string)
	return v
}

// GetStrings returns the string members of the array stored under key.
func (o *OMap) GetStrings(key string) []string {
	arr, _ := o.m[key].([]any)
	out := []string{}
	for _, item := range arr {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// ParseJSON decodes JSON into nil, bool, string, json.Number, []any and *OMap.
func ParseJSON(data []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	v, err := decodeValue(dec)
	if err != nil {
		return nil, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, fmt.Errorf("unexpected data after JSON value")
	}
	return v, nil
}

func decodeValue(dec *json.Decoder) (any, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	delim, isDelim := tok.(json.Delim)
	if !isDelim {
		return tok, nil
	}
	switch delim {
	case '{':
		obj := NewOMap()
		for dec.More() {
			keyTok, err := dec.Token()
			if err != nil {
				return nil, err
			}
			val, err := decodeValue(dec)
			if err != nil {
				return nil, err
			}
			obj.Set(keyTok.(string), val)
		}
		_, err := dec.Token()
		return obj, err
	case '[':
		arr := []any{}
		for dec.More() {
			val, err := decodeValue(dec)
			if err != nil {
				return nil, err
			}
			arr = append(arr, val)
		}
		_, err := dec.Token()
		return arr, err
	}
	return nil, fmt.Errorf("unexpected delimiter %q", delim)
}

// jsQuote quotes a string the way JSON.stringify does: only quotes,
// backslashes and control characters are escaped.
func jsQuote(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 {
				fmt.Fprintf(&b, `\u%04x`, r)
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

// marshalPlain is json.Marshal without HTML escaping.
func marshalPlain(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// StringifyJSON renders a value as JSON indented by two spaces, in the layout
// JSON.stringify(value, null, 2) produces. Structs go through encoding/json first.
func StringifyJSON(v any) string {
	var b strings.Builder
	writeJSON(&b, normalizeJSON(v), 0, true)
	return b.String()
}

// CompactJSON renders a value as JSON on one line, like JSON.stringify(value).
func CompactJSON(v any) string {
	var b strings.Builder
	writeJSON(&b, normalizeJSON(v), 0, false)
	return b.String()
}

func normalizeJSON(v any) any {
	switch v.(type) {
	case nil, bool, string, json.Number, []any, *OMap:
		return v
	}
	raw, err := marshalPlain(v)
	if err != nil {
		panic(fmt.Sprintf("cannot encode %T as JSON: %v", v, err))
	}
	parsed, err := ParseJSON(raw)
	if err != nil {
		panic(fmt.Sprintf("cannot re-read encoded %T: %v", v, err))
	}
	return parsed
}

func writeJSON(b *strings.Builder, v any, depth int, pretty bool) {
	newline := func(d int) {
		if pretty {
			b.WriteByte('\n')
			b.WriteString(strings.Repeat("  ", d))
		}
	}
	switch t := v.(type) {
	case nil:
		b.WriteString("null")
	case bool:
		if t {
			b.WriteString("true")
		} else {
			b.WriteString("false")
		}
	case string:
		b.WriteString(jsQuote(t))
	case json.Number:
		b.WriteString(t.String())
	case []any:
		if len(t) == 0 {
			b.WriteString("[]")
			return
		}
		b.WriteByte('[')
		for i, item := range t {
			if i > 0 {
				b.WriteByte(',')
			}
			newline(depth + 1)
			writeJSON(b, normalizeJSON(item), depth+1, pretty)
		}
		newline(depth)
		b.WriteByte(']')
	case *OMap:
		if t == nil || t.Len() == 0 {
			b.WriteString("{}")
			return
		}
		b.WriteByte('{')
		for i, key := range t.keys {
			if i > 0 {
				b.WriteByte(',')
			}
			newline(depth + 1)
			b.WriteString(jsQuote(key))
			b.WriteByte(':')
			if pretty {
				b.WriteByte(' ')
			}
			writeJSON(b, normalizeJSON(t.m[key]), depth+1, pretty)
		}
		newline(depth)
		b.WriteByte('}')
	default:
		panic(fmt.Sprintf("unsupported JSON value %T", v))
	}
}

// Ordered is a string-keyed map that keeps insertion order through JSON.
type Ordered[V any] struct {
	keys []string
	m    map[string]V
}

func (o *Ordered[V]) Get(key string) (V, bool) {
	v, ok := o.m[key]
	return v, ok
}

func (o *Ordered[V]) Set(key string, value V) {
	if o.m == nil {
		o.m = map[string]V{}
	}
	if _, ok := o.m[key]; !ok {
		o.keys = append(o.keys, key)
	}
	o.m[key] = value
}

func (o *Ordered[V]) Delete(key string) {
	if _, ok := o.m[key]; !ok {
		return
	}
	delete(o.m, key)
	for i, k := range o.keys {
		if k == key {
			o.keys = append(o.keys[:i:i], o.keys[i+1:]...)
			break
		}
	}
}

func (o Ordered[V]) Keys() []string { return append([]string(nil), o.keys...) }

func (o Ordered[V]) Len() int { return len(o.keys) }

// IsZero reports an absent map, so `omitzero` drops it but keeps a present `{}`.
func (o Ordered[V]) IsZero() bool { return o.m == nil }

func (o Ordered[V]) Clone() Ordered[V] {
	out := Ordered[V]{}
	if o.m != nil {
		out.m = map[string]V{}
	}
	for _, k := range o.keys {
		out.Set(k, o.m[k])
	}
	return out
}

func (o Ordered[V]) MarshalJSON() ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteByte('{')
	for i, key := range o.keys {
		if i > 0 {
			buf.WriteByte(',')
		}
		buf.WriteString(jsQuote(key))
		buf.WriteByte(':')
		raw, err := marshalPlain(o.m[key])
		if err != nil {
			return nil, err
		}
		buf.Write(raw)
	}
	buf.WriteByte('}')
	return buf.Bytes(), nil
}

func (o *Ordered[V]) UnmarshalJSON(data []byte) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	if tok == nil {
		*o = Ordered[V]{}
		return nil
	}
	if d, ok := tok.(json.Delim); !ok || d != '{' {
		return fmt.Errorf("expected a JSON object")
	}
	*o = Ordered[V]{m: map[string]V{}}
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return err
		}
		var value V
		if err := dec.Decode(&value); err != nil {
			return err
		}
		o.Set(keyTok.(string), value)
	}
	return nil
}

// localeLess orders names the way String.prototype.localeCompare does for the
// plain names vibepack sorts: letters compare without regard to case, and
// lower case comes first when that is the only difference.
func localeLess(a, b string) bool {
	la, lb := strings.ToLower(a), strings.ToLower(b)
	if la != lb {
		return la < lb
	}
	return a > b
}

func sortLocale(items []string) {
	sort.SliceStable(items, func(i, j int) bool { return localeLess(items[i], items[j]) })
}

func dedupe(items []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, item := range items {
		if !seen[item] {
			seen[item] = true
			out = append(out, item)
		}
	}
	return out
}

func contains[T comparable](items []T, want T) bool {
	for _, item := range items {
		if item == want {
			return true
		}
	}
	return false
}
