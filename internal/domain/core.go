// Package domain owns the transaction and authorization boundary of TripPanel.
package domain

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

type M = map[string]any
type App struct {
	tabUp  tabUpConfig
	Auth   *Auth
	DB     *sql.DB
	Path   string
	opened os.FileInfo
	House  bool
	Tiles  M
	Mail   *MailConfig
}
type Request struct {
	verifiedBrowser                      string
	temporary                            *os.File
	App                                  *App
	Tx                                   *sql.Tx
	R                                    *http.Request
	W                                    http.ResponseWriter
	Data, Member                         M
	Session, Trip, Lang                  string
	Action                               []string
	Write, MCP, MCPRead, PublicTravelers bool
	Status                               int
}

type Problem struct {
	Status  int
	Message string
	Review  M
}

func (p Problem) Error() string                   { return p.Message }
func fail(status int, msg string)                 { panic(Problem{Status: status, Message: msg}) }
func failReview(status int, msg string, review M) { panic(Problem{status, msg, review}) }
func check(err error) {
	if err != nil {
		panic(err)
	}
}
func (q *Request) Rows(query string, args ...any) []M {
	rows, err := q.Tx.Query(query, args...)
	check(err)
	defer rows.Close()
	names, err := rows.Columns()
	check(err)
	rowsOut := []M{}
	vals := make([]any, len(names))
	ptrs := make([]any, len(names))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	for rows.Next() {
		check(rows.Scan(ptrs...))
		m := M{}
		for i, name := range names {
			m[name] = vals[i]
		}
		rowsOut = append(rowsOut, m)
	}
	check(rows.Err())
	return rowsOut
}
func (q *Request) One(query string, args ...any) M {
	rows := q.Rows(query, args...)
	if len(rows) > 0 {
		return rows[0]
	}
	return nil
}
func (q *Request) Exec(query string, args ...any) sql.Result {
	r, err := q.Tx.Exec(query, args...)
	check(err)
	return r
}
func (q *Request) Reopen(between ...func()) {
	if q.Tx != nil {
		check(q.Tx.Commit())
		q.Tx = nil
	}
	for _, fn := range between {
		fn()
	}
	tx, err := q.App.DB.BeginTx(q.R.Context(), nil)
	check(err)
	q.Tx = tx
}
func (q *Request) Writer() {
	if q.Member == nil || q.Member["role"] == "viewer" {
		fail(403, "Necesitas permiso de aportación.")
	}
}
func (q *Request) Owner() {
	if q.Member == nil || q.One("SELECT owner FROM trips WHERE id=?", q.Trip)["owner"] != q.Member["id"] {
		fail(403, "Solo quien creó el viaje puede gestionar el acceso.")
	}
}
func (q *Request) ReadJSON() M {
	q.checkOrigin()
	t, _, _ := mime.ParseMediaType(q.R.Header.Get("Content-Type"))
	if t != "application/json" {
		fail(415, "Se requiere JSON.")
	}
	n := q.R.ContentLength
	if n <= 0 || n > 6<<20 {
		fail(413, "Petición vacía o demasiado grande.")
	}
	b, err := io.ReadAll(io.LimitReader(q.R.Body, n))
	var value any
	if err != nil || int64(len(b)) != n || !utf8.Valid(b) || !validPairs(b) || json.Unmarshal(b, &value) != nil {
		fail(400, "JSON no válido.")
	}
	m, ok := value.(M)
	if !ok {
		fail(400, "Se requiere un objeto JSON.")
	}
	return m
}
func (q *Request) File(data []byte, mimeType, filename string) any {
	h := q.W.Header()
	h.Set("Content-Type", mimeType)
	if filename != "" && h.Get("Content-Disposition") == "" {
		h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
	}
	return data
}

func now() string { return time.Now().UTC().Format("2006-01-02T15:04:05+00:00") }
func key() string {
	var b [24]byte
	_, err := rand.Read(b[:])
	check(err)
	return base64.RawURLEncoding.EncodeToString(b[:])
}
func digest(s string) string { sum := sha256.Sum256([]byte(s)); return hex.EncodeToString(sum[:]) }
func str(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case []byte:
		return string(x)
	case int, int64, float64, json.Number:
		return fmt.Sprint(x)
	}
	return ""
}
func num(v any) int {
	switch x := v.(type) {
	case int:
		return x
	case int64:
		return int(x)
	case float64:
		return int(x)
	case bool:
		if x {
			return 1
		}
	}
	n, _ := strconv.Atoi(str(v))
	return n
}
func obj(v any) M {
	if x, ok := v.(M); ok && x != nil {
		return x
	}
	return M{}
}
func arr(v any) []any {
	a := []any{}
	switch x := v.(type) {
	case []any:
		if x != nil {
			return x
		}
	case []string:
		for _, s := range x {
			a = append(a, s)
		}
	case []M:
		for _, m := range x {
			a = append(a, m)
		}
	}
	return a
}
func truth(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case string:
		return x != ""
	case []byte:
		return len(x) > 0
	case M:
		return len(x) > 0
	case []any, []string, []M:
		return len(arr(x)) > 0
	case float64:
		return x != 0
	}
	return num(v) != 0
}
func jsonText(v any) string { b, err := json.Marshal(v); check(err); return string(b) }
func decode(raw any) M {
	if v, ok := raw.(M); ok {
		return v
	}
	var m M
	_ = json.Unmarshal([]byte(str(raw)), &m)
	return obj(m)
}
func field(data M, name string, limit int, required bool) string {
	raw, exists := data[name]
	s, ok := raw.(string)
	if exists && !ok || utf8.RuneCountInString(s) > limit || strings.IndexFunc(s, func(r rune) bool { return r < 32 && r != '\r' && r != '\n' && r != '\t' }) >= 0 {
		fail(400, "Campo no válido.")
	}
	s = strings.Join(strings.Fields(s), " ")
	if required && s == "" {
		fail(400, "Completa los campos obligatorios.")
	}
	return s
}

func resource(file string) []byte {
	b, err := os.ReadFile(file)
	if os.IsNotExist(err) {
		b, err = os.ReadFile(filepath.Join("../..", file))
	}
	check(err)
	return b
}

var demo = decode(resource("fixtures/replay-viaje.json"))

//go:embed schema.sql
var schema string

func OpenDB(path string) (*sql.DB, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	dsn := (&url.URL{Scheme: "file", Path: absolute}).String() + "?_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)&_txlock=immediate"
	strict := false
	if mode, ok := os.LookupEnv("TRIPPANEL_REQUIRE_EXISTING_DB"); ok {
		switch mode {
		case "1":
			strict = true

		case "0":
		default:
			return nil, fmt.Errorf("TRIPPANEL_REQUIRE_EXISTING_DB debe valer 0 o 1")
		}
	}
	if strict && !(&App{Path: absolute}).writable() {
		return nil, fmt.Errorf("el volumen o la base de datos de TripPanel no están disponibles")
	}
	if !strict {
		f, createErr := os.OpenFile(absolute, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
		if createErr == nil {
			if err := f.Close(); err != nil {
				return nil, err
			}
		} else if !os.IsExist(createErr) {
			return nil, createErr
		}
	}
	db, err := sql.Open("sqlite", dsn+"&mode=rw")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(12)
	if strict {
		if _, err = db.Exec(schemaCheck); err != nil {
			db.Close()
			return nil, err
		}
	}
	if err = initialize(db); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}
func initialize(db *sql.DB) error {
	if _, err := db.Exec("PRAGMA journal_mode=WAL"); err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var legacy int
	if err = tx.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name='bookings' AND type='table'").Scan(&legacy); err != nil {
		return err
	}
	if legacy > 0 {
		if _, err = tx.Exec("ALTER TABLE bookings RENAME TO booking_records; ALTER TABLE booking_records ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0"); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(schema); err != nil {
		return err
	}
	// Keep a downgraded server from exposing a private locator as a flight number.
	q := Request{Tx: tx}
	if err := protectLocators(&q); err != nil {
		return err
	}
	return tx.Commit()
}
func protectLocators(q *Request) (err error) {
	rows, err := q.Tx.Query(`SELECT trip,id,data FROM booking_records WHERE json_extract(data,'$.kind')='flight' AND json_extract(data,'$.flightNumber')!=''`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var updates [][2]string
	for rows.Next() {
		var t, id, data string
		if err = rows.Scan(&t, &id, &data); err != nil {
			return err
		}
		b := decode(data)
		separateFlightNumber(b)
		if b["flightNumber"] == "" {
			updates = append(updates, [2]string{t, id})
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for _, item := range updates {
		if _, err = q.Tx.Exec(`UPDATE booking_records SET data=json_set(data,'$.flightNumber','') WHERE trip=? AND id=?`, item[0], item[1]); err != nil {
			return err
		}
	}
	return nil
}
func NewApp(path string) (*App, error) {
	if (os.Getenv("TRIPPANEL_OSRM_URL") != "" || os.Getenv("TRIPPANEL_OSRM_DATASET") != "") && !routingAvailable() {
		return nil, fmt.Errorf("configuración de OSRM no válida")
	}
	auth, err := NewAuth()
	if err != nil {
		return nil, err
	}
	cfg, err := configureTabUp(auth)
	if err != nil {
		return nil, err
	}
	db, err := OpenDB(path)
	if err != nil {
		return nil, err
	}
	opened, err := os.Stat(path)
	if err != nil {
		db.Close()
		return nil, err
	}
	return &App{tabUp: cfg, DB: db, Auth: auth, Path: path, opened: opened}, nil
}

// encoding/json replaces unpaired UTF-16 escapes. Refuse them before a
// replacement character can change an identifier or the meaning of a patch.
func validPairs(raw []byte) bool {
	high := false
	for i := 0; i < len(raw); i++ {
		if raw[i] != '\\' {
			if high {
				return false
			}
			continue
		}
		i++
		if i >= len(raw) || raw[i] != 'u' {
			if high {
				return false
			}
			continue
		}
		if i+4 >= len(raw) {
			return false
		}
		n, err := strconv.ParseUint(string(raw[i+1:i+5]), 16, 16)
		if err != nil {
			return false
		}
		i += 4
		if high != (0xdc00 <= n && n <= 0xdfff) {
			return false
		}
		high = 0xd800 <= n && n <= 0xdbff
	}
	return !high
}
