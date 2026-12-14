package domain

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const walletMetadata = 256 << 10
const badWallet = "Comprueba que el archivo sea el pase .pkpass original y esté íntegro."

var walletGoogle = regexp.MustCompile(`^https://pay\.google\.com/gp/v/save/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`)

// Reject duplicate object keys at any depth: the verifier and the wallet
// application must see identical metadata, including the manifest.
func walletJSON(data []byte) M {
	if !utf8.Valid(data) || !json.Valid(data) {
		return nil
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	var valid func(int) bool
	valid = func(depth int) bool {
		if depth > 64 {
			return false
		}
		t, err := d.Token()
		if err != nil {
			return false
		}
		delim, ok := t.(json.Delim)
		if !ok {
			return true
		}
		seen := map[string]bool{}
		for d.More() {
			if delim == '{' {
				key, e := d.Token()
				if e != nil || seen[str(key)] {
					return false
				}
				seen[str(key)] = true
			}
			if !valid(depth + 1) {
				return false
			}
		}
		_, e := d.Token()
		return e == nil
	}
	if !valid(0) {
		return nil
	}
	var result M
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if decoder.Decode(&result) != nil {
		return nil
	}
	return result
}
func walletFile(f *zip.File) []byte {
	if f == nil || f.UncompressedSize64 > walletMetadata {
		return nil
	}
	in, err := f.Open()
	if err != nil {
		return nil
	}
	defer in.Close()
	data, e := io.ReadAll(io.LimitReader(in, walletMetadata+1))
	if e != nil || len(data) > walletMetadata {
		return nil
	}
	return data
}
func walletEntries(raw []byte) map[string]*zip.File {
	// Bound the central directory before the archive reader allocates entries.
	end := bytes.LastIndex(raw, []byte("PK\x05\x06"))
	if end < 0 || end+22 > len(raw) {
		return nil
	}
	d := raw[end+4:]
	u16 := func(i int) int { return int(binary.LittleEndian.Uint16(d[i:])) }
	total, size, offset := u16(6), int(binary.LittleEndian.Uint32(d[8:])), int(binary.LittleEndian.Uint32(d[12:]))
	if u16(0) != 0 || u16(2) != 0 || u16(4) != total || total < 3 || total > 256 || size > walletMetadata || offset+size != end || end+22+u16(16) != len(raw) {
		return nil
	}
	z, e := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if e != nil || len(z.File) != total {
		return nil
	}
	files := map[string]*zip.File{}
	seen := map[string]bool{}
	remaining := uint64(16 << 20)
	for _, file := range z.File {
		name := file.Name
		if seen[name] || file.Flags&1 != 0 || file.Method != zip.Store && file.Method != zip.Deflate || strings.ContainsAny(name, "\\\x00") || !fs.ValidPath(strings.TrimSuffix(name, "/")) || strings.TrimSuffix(name, "/") == "." {
			return nil
		}
		seen[name] = true
		if strings.HasSuffix(name, "/") {
			continue
		}
		if file.UncompressedSize64 > remaining {
			return nil
		}
		remaining -= file.UncompressedSize64
		files[name] = file
	}
	for _, name := range []string{"pass.json", "manifest.json", "signature"} {
		if files[name] == nil || files[name].UncompressedSize64 > walletMetadata {
			return nil
		}
	}
	return files
}
func verifyPassSignature(ctx context.Context, signature, manifest []byte) bool {
	// This verifies integrity over the original manifest bytes. Apple Wallet
	// validates signer trust and pass entitlement when the pass is opened.
	const unavailable = "No se ha podido comprobar la firma. Inténtalo más tarde."
	file, err := os.CreateTemp("", "trippanel-wallet-*")
	if err != nil {
		fail(503, unavailable)
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(manifest)
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil {
		fail(503, unavailable)
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "openssl", "smime", "-verify", "-binary", "-inform", "DER", "-noverify", "-content", file.Name(), "-out", os.DevNull)
	cmd.Stdin = bytes.NewReader(signature)
	err = cmd.Run()
	var exit *exec.ExitError
	if ctx.Err() != nil || err != nil && !errors.As(err, &exit) {
		fail(503, unavailable)
	}
	return err == nil
}
func applePass(ctx context.Context, value any) []byte {
	encoded, ok := value.(string)
	if !ok || len(encoded) > base64.StdEncoding.EncodedLen(documentLimit) {
		fail(400, "Selecciona un pase .pkpass de hasta 4 MiB.")
	}
	raw, e := base64.StdEncoding.DecodeString(encoded)
	if e != nil || strings.ContainsAny(encoded, "\r\n") || len(raw) > documentLimit {
		fail(400, badWallet)
	}
	files := walletEntries(raw)
	if files == nil {
		fail(400, badWallet)
	}
	manifest, signature := walletFile(files["manifest.json"]), walletFile(files["signature"])
	hashes := walletJSON(manifest)
	if len(signature) == 0 || len(hashes) != len(files)-2 {
		fail(400, badWallet)
	}
	for name, f := range files {
		if name == "signature" || name == "manifest.json" {
			continue
		}
		expected, ok := hashes[name].(string)
		if !ok {
			fail(400, badWallet)
		}
		in, err := f.Open()
		if err != nil {
			fail(400, badWallet)
		}
		h := sha1.New() // The PKPass format specifies SHA-1 for individual files.
		count, err := io.Copy(h, io.LimitReader(in, int64(f.UncompressedSize64)+1))
		in.Close()
		if err != nil || uint64(count) != f.UncompressedSize64 || hex.EncodeToString(h.Sum(nil)) != expected {
			fail(400, badWallet)
		}
	}
	info := walletJSON(walletFile(files["pass.json"]))
	if !bookingInteger(info["formatVersion"]) || num(info["formatVersion"]) != 1 {
		fail(400, badWallet)
	}
	for _, k := range []string{"passTypeIdentifier", "serialNumber", "teamIdentifier", "organizationName", "description"} {
		if s, ok := info[k].(string); !ok || s == "" {
			fail(400, badWallet)
		}
	}
	if !verifyPassSignature(ctx, signature, manifest) {
		fail(400, badWallet)
	}
	return raw
}
func walletStatus(r M) M {
	return M{"version": num(r["version"]), "apple": truth(r["apple"]), "google": truth(r["google"])}
}
func (q *Request) assignedBooking(id string) M {
	b := readBooking(q.bookingRow(id)["data"])
	if !bookingIncludes(b["travelers"], str(q.Member["id"])) {
		fail(404, "Cartera no disponible.")
	}
	return b
}
func (q *Request) bookingWallet(id string, item []string) any {
	b := q.assignedBooking(id)
	d := q.Data
	var raw []byte
	kind, value := str(d["kind"]), d["value"]
	if q.Write {
		if len(item) != 0 {
			fail(404, "Pase no disponible.")
		}
		if !bookingInteger(d["version"]) || num(d["version"]) < 0 || kind != "apple" && kind != "google" || len(d) != 3 || !bookingHas(d, "value") {
			fail(400, "Comprueba el tipo y la versión de la cartera.")
		}
		if value != nil && kind == "apple" {
			q.Reopen(func() { raw = applePass(q.R.Context(), value); value = digest(string(raw)) })
			q.Session = q.AuthSession(false)
			q.SelectTrip(q.Trip)
			q.assignedBooking(id)
		} else if value != nil && (len(str(value)) > 32768 || !walletGoogle.MatchString(str(value))) {
			fail(400, "Pega el enlace original de Google Wallet de pay.google.com.")
		}
	}
	r := q.One("SELECT version,apple,google FROM booking_wallets WHERE trip=? AND booking=? AND principal=?", q.Trip, id, q.Member["session"])
	if !q.Write {
		if len(item) == 0 {
			return walletStatus(r)
		}
		if slices.Equal(item, []string{"google"}) && truth(r["google"]) {
			return M{"url": r["google"]}
		}
		if len(item) == 1 && truth(r["apple"]) && (item[0] == "apple.pkpass" || item[0] == "boarding" && b["kind"] == "flight") {
			data := q.One("SELECT content FROM wallet_files WHERE sha=?", r["apple"])
			if data == nil {
				fail(404, "Pase no disponible.")
			}
			pass := data["content"].([]byte)
			if item[0] == "apple.pkpass" {
				return q.File(pass, "application/vnd.apple.pkpass", "pase.pkpass")
			}
			info := walletJSON(walletFile(walletEntries(pass)["pass.json"]))
			if info == nil {
				fail(422, "No se han podido leer los datos del pase guardado.")
			}
			return boardingDetails(info, b, q.tripZone())
		}
		fail(404, "Pase no disponible.")
	}
	if r[kind] == value {
		return walletStatus(r)
	}
	if num(d["version"]) != num(r["version"]) {
		fail(409, "Tu cartera ha cambiado. Vuelve a abrirla antes de guardar.")
	}
	if raw != nil {
		q.Exec("INSERT OR IGNORE INTO wallet_files(sha,content) VALUES(?,?)", value, raw)
	}
	next := M{"apple": r["apple"], "google": r["google"], "version": num(r["version"]) + 1}
	next[kind] = value
	q.Exec(`INSERT INTO booking_wallets(trip,booking,principal,version,apple,google) VALUES(?,?,?,?,?,?)
 ON CONFLICT(trip,booking,principal) DO UPDATE SET version=excluded.version,apple=excluded.apple,google=excluded.google`, q.Trip, id, q.Member["session"], next["version"], next["apple"], next["google"])
	if kind == "apple" && truth(r["apple"]) {
		q.Exec("DELETE FROM wallet_files WHERE sha=? AND NOT EXISTS (SELECT 1 FROM booking_wallets WHERE apple=?)", r["apple"], r["apple"])
	}
	return walletStatus(next)
}
