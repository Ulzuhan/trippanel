package domain

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/png"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/image/draw"
)

const captureTextLimit = 24000

var documentQueue = make(chan struct{}, 2)
var documentWorker = make(chan struct{}, 1)

// Wait only outside any SQLite transaction. One conversion runs and at
// most one more may wait, without keeping a worker after a client leaves.
func waitForDocument(ctx context.Context, status int) func() {
	select {
	case documentQueue <- struct{}{}:
	default:
		fail(status, "Hay otros documentos en proceso. Vuelve a intentarlo en un momento.")
	}
	select {
	case documentWorker <- struct{}{}:
		return func() { <-documentWorker; <-documentQueue }
	case <-ctx.Done():
		<-documentQueue
		if status == 503 {
			fail(status, "No se pudo generar el PDF.")
		}
		fail(422, "La lectura ha tardado demasiado. Prueba con una sola página.")
	}
	return nil
}
func captureLimit(s string, limit int) string {
	runes := []rune(s)
	return string(runes[:min(len(runes), limit)])
}
func captureCommand(parent context.Context, folder, tool string, args ...string) {
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, tool, args...)
	cmd.Dir = folder
	cmd.Env = append(os.Environ(), "OMP_THREAD_LIMIT=1")
	if err := cmd.Run(); err != nil {
		if errors.Is(err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
			fail(503, "La extracción necesita Poppler y Tesseract instalados en el servidor.")
		}
		if ctx.Err() != nil {
			fail(422, "La lectura ha tardado demasiado. Prueba con una sola página.")
		}
		fail(422, "No se pudo leer el documento. Comprueba que se abre y que no está protegido con contraseña.")
	}
}
func captureText(path string) string {
	file, err := os.Open(path)
	check(err)
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, 4*captureTextLimit))
	check(err)
	return captureLimit(string(data), captureTextLimit)
}
func captureImage(raw []byte, folder, source string) string {
	config, _, err := image.DecodeConfig(bytes.NewReader(raw))
	const problem = "No se pudo leer la captura."
	if err != nil || config.Width <= 0 || config.Height <= 0 || config.Width > 24000000/config.Height {
		fail(422, problem)
	}
	const limit = 6000000
	pixels := config.Width * config.Height
	if pixels <= limit {
		return source
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		fail(422, problem)
	}
	scale := math.Sqrt(float64(limit) / float64(pixels))
	width, height := max(1, int(float64(config.Width)*scale)), max(1, int(float64(config.Height)*scale))
	if width > limit/height {
		fail(422, problem)
	}
	target := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.ApproxBiLinear.Scale(target, target.Bounds(), img, img.Bounds(), draw.Src, nil)
	file, err := os.Create(filepath.Join(folder, "lectura.png"))
	check(err)
	encoder := png.Encoder{CompressionLevel: png.BestSpeed}
	err = encoder.Encode(file, target)
	closeErr := file.Close()
	check(err)
	check(closeErr)
	return "lectura.png"
}
func (q *Request) extractDocument(ext string, raw []byte) string {
	// Bound the whole task as well as each subprocess; a four-page scan
	// may otherwise take nine full timeouts.
	ctx, cancel := context.WithTimeout(q.R.Context(), 90*time.Second)
	defer cancel()
	release := waitForDocument(ctx, 429)
	defer release()
	if documentTypes[ext] == "" || documentFormat(raw) != ext {
		fail(415, "Selecciona un PDF, PNG o JPEG.")
	}
	folder, err := os.MkdirTemp("", "trippanel-")
	check(err)
	defer os.RemoveAll(folder)
	source := "original." + ext
	check(os.WriteFile(filepath.Join(folder, source), raw, 0600))
	ocr := func(image string) string {
		lang := os.Getenv("TRIPPANEL_OCR_LANG")
		if lang == "" {
			lang = "eng"
		}
		captureCommand(ctx, folder, "tesseract", image, "ocr", "-l", lang, "--psm", "6")
		return captureText(filepath.Join(folder, "ocr.txt"))
	}
	if ext != "pdf" {
		return ocr(captureImage(raw, folder, source))
	}
	captureCommand(ctx, folder, "pdftotext", "-layout", "-enc", "UTF-8", "-f", "1", "-l", "4", source, "text.txt")
	pages := strings.Split(captureText(filepath.Join(folder, "text.txt")), "\f")
	if len(pages) > 1 && strings.TrimSpace(pages[len(pages)-1]) == "" {
		pages = pages[:len(pages)-1]
	}
	pages = pages[:min(4, len(pages))]
	for i, page := range pages {
		if strings.TrimSpace(page) != "" {
			continue
		}
		number := strconv.Itoa(i + 1)
		captureCommand(ctx, folder, "pdftoppm", "-f", number, "-l", number, "-singlefile", "-scale-to", "1800", "-png", source, "page")
		pages[i] = ocr("page.png")
	}
	return captureLimit(strings.Join(pages, "\n\n"), captureTextLimit)
}
