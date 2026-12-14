package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	baseline  = "release/rollback-image"
	autoLabel = "release-automatica"
	bot       = "kaicorp-release[bot]"
	renovate  = "renovate[bot]"
	baseAPI   = "repos/" + repo
)

var releaseFiles = []string{"VERSION", "CHANGELOG.md", baseline}

type user struct{ Login string }
type pull struct {
	Number   int
	Title    string
	User     user
	MergedBy user   `json:"merged_by"`
	Commit   string `json:"merge_commit_sha"`
	Merged   string `json:"merged_at"`
	Base     struct{ Ref string }
	Labels   []struct{ Name string }
	Node     string `json:"node_id"`
	HTML     string `json:"html_url"`
}

func (p pull) hasLabel() bool {
	for _, l := range p.Labels {
		if l.Name == autoLabel {
			return true
		}
	}
	return false
}

type decision struct {
	Head, Last, Base, Version, Result, CI string
	Pulls, Outside, Skip, Red             []string
}

func api(path string) []byte { return run(nil, "gh", "api", baseAPI+path) }
func post(path string, data object) []byte {
	return run(encode(data), "gh", "api", path, "--method", "POST", "--input", "-")
}
func merged(commit string) *pull {
	var result *pull
	for _, p := range decode[[]pull](api("/commits/" + commit + "/pulls")) {
		if p.Commit != commit || p.Merged == "" || p.Base.Ref != "main" {
			continue
		}
		if result != nil {
			return nil
		}
		full := decode[pull](api(fmt.Sprintf("/pulls/%d", p.Number)))
		if full.Merged == "" || full.Commit != commit || full.Base.Ref != "main" {
			return nil
		}
		result = &full
	}
	return result
}
func outside(path string) bool {
	return path == "renovate.json" || path == ".github/workflows/release-auto.yml" || path == "cmd/release/auto.go" || path == "cmd/release/auto_test.go" || path == "README.md" || strings.HasPrefix(path, "docs/")
}
func guarded(path string) bool {
	return strings.HasPrefix(path, "internal/domain/") || strings.HasPrefix(path, "release/")
}
func changed(base, head string) []string {
	data := run(nil, "git", "diff", "--no-renames", "--name-only", "-z", base, head)
	if len(data) == 0 {
		return nil
	}
	return strings.Split(strings.TrimSuffix(string(data), "\x00"), "\x00")
}
func classify(d *decision, head string) {
	for _, c := range strings.Fields(git("rev-list", "--first-parent", "--reverse", d.Base+".."+head)) {
		p := merged(c)
		if p == nil {
			d.Skip = append(d.Skip, c[:7]+" sin PR de main")
			continue
		}
		files := changed(c+"^", c)
		title := fmt.Sprintf("#%d %s", p.Number, strings.Join(strings.Fields(p.Title), " "))
		docs := len(files) > 0
		for _, path := range files {
			if !outside(path) {
				docs = false
			}
		}
		switch {
		case p.User.Login == renovate && p.MergedBy.Login == renovate:
			d.Pulls = append(d.Pulls, title)
		case docs:
			d.Outside = append(d.Outside, title)
		default:
			d.Skip = append(d.Skip, title+" necesita revisión manual")
			continue
		}
		for _, path := range files {
			if guarded(path) {
				d.Red = append(d.Red, "Revisar manualmente "+path)
			}
		}
	}
}
func next(tag string) string {
	version(tag)
	n := version(tag) % 10000
	require(n < 9999, "El parche supera el rango admitido")
	return tag[1:strings.LastIndex(tag, ".")+1] + fmt.Sprint(n+1)
}
func last(head string) decision {
	require(shaRE.MatchString(head), "Commit de release incorrecto")
	list := tags(head)
	require(len(list) > 0, "No hay una versión de referencia en main")
	return decision{Head: head, Last: list[0], Base: git("rev-parse", list[0]+"^{commit}")}
}
func ci(head string) string {
	result := runs(".github/workflows/ci.yml", head, "main")
	if len(result) == 0 || result[0].Status != "completed" {
		return "pending"
	}
	if result[0].Conclusion == "success" {
		return "success"
	}
	return "failure"
}
func evaluate() decision {
	d := last(git("rev-parse", "HEAD"))
	if git("show", d.Head+":VERSION") != d.Last[1:] {
		d.Red = append(d.Red, "Existe una versión preparada sin tag")
	}
	classify(&d, d.Head)
	if len(d.Pulls) == 0 {
		d.Skip = append(d.Skip, "Sin actualizaciones automáticas de Renovate")
	}
	different := false
	for _, f := range changed(d.Base, d.Head) {
		if !outside(f) && !strings.HasPrefix(f, ".github/") {
			different = true
		}
	}
	if !different {
		d.Skip = append(d.Skip, "La imagen no ha cambiado")
	}
	if decode[map[string]string]([]byte(git("show", d.Head+":release/deploy.json")))["deploy"] != "auto" {
		d.Red = append(d.Red, "El despliegue requiere revisión manual")
	}
	if !released(d.Last, publication(d.Last, d.Base)) {
		d.Red = append(d.Red, "No se publicó "+d.Last)
	}
	pages := decode[[][]pull](run(nil, "gh", "api", "--paginate", "--slurp", baseAPI+"/pulls?state=open&base=main&per_page=100"))
	for _, page := range pages {
		for _, p := range page {
			if p.hasLabel() {
				d.Red = append(d.Red, fmt.Sprintf("Sigue abierto el PR de release #%d", p.Number))
			}
		}
	}
	d.CI = ci(d.Head)
	deadline := time.Now().Add(30 * time.Minute)
	for d.CI == "pending" && len(d.Red)+len(d.Skip) == 0 && time.Now().Before(deadline) {
		time.Sleep(30 * time.Second)
		d.CI = ci(d.Head)
	}
	if d.CI == "failure" || d.CI == "pending" && len(d.Skip) == 0 {
		d.Red = append(d.Red, "La CI de main no está en verde")
	}
	switch {
	case len(d.Red) > 0:
		d.Result = "red"
	case len(d.Skip) > 0:
		d.Result = "skip"
	default:
		d.Result = "release"
		d.Version = next(d.Last)
	}
	return d
}
func output(key, value string) {
	s := key + "=" + value
	fmt.Println(s)
	if path := os.Getenv("GITHUB_OUTPUT"); path != "" {
		f, e := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
		check(e)
		defer f.Close()
		_, e = fmt.Fprintln(f, s)
		check(e)
	}
}
func decide(out string, dry bool) {
	d := evaluate()
	write(out, encode(d))
	output("result", d.Result)
	if d.Version != "" {
		output("version", d.Version)
	}
	summary := fmt.Sprintf("## TripPanel · %s\n\n%s\n", d.Result, d.Head)
	for _, list := range [][]string{d.Red, d.Skip, d.Pulls, d.Outside} {
		for _, x := range list {
			summary += "- " + x + "\n"
		}
	}
	fmt.Print(summary)
	if p := os.Getenv("GITHUB_STEP_SUMMARY"); p != "" {
		write(p, []byte(summary))
	}
	require(dry || d.Result != "red", "Se requiere revisión manual")
}
func publishedDigest(t string) string { version(t); return image + "@" + remote(image+":"+t[1:]) }
func checkTag(commit string) {
	require(shaRE.MatchString(commit), "Se requiere el commit exacto")
	git("merge-base", "--is-ancestor", commit, "HEAD")
	d := last(commit)
	want := next(d.Last)
	title := "Preparar v" + want
	require(regexp.MustCompile("^"+regexp.QuoteMeta(title)+`( \(#[0-9]+\))?$`).MatchString(git("show", "-s", "--format=%s", commit)), "Título incorrecto")
	p := merged(commit)
	require(p != nil && p.User.Login == bot && p.MergedBy.Login == bot && p.Title == title && p.hasLabel(), "No procede de la aplicación de releases")
	require(git("show", commit+":VERSION") == want && git("tag", "--list", "v"+want) == "", "Versión no disponible")
	for _, path := range changed(commit+"^", commit) {
		require(slices.Contains(releaseFiles, path), "El commit contiene otros cambios")
	}
	classify(&d, commit+"^")
	require(len(d.Pulls) > 0 && len(d.Skip)+len(d.Red) == 0, "Hay cambios que exigen revisión")
	require(string(run(nil, "git", "show", commit+":"+baseline)) == publishedDigest(d.Last)+"\n", "El digest de retorno no corresponde a la publicación anterior")
	require(ci(commit) == "success", "La CI del commit no está en verde")
	output("version", want)
}
func loadDecision(path string) decision {
	d := decode[decision](read(path))
	require(d.Result == "release" && d.Head == git("rev-parse", "HEAD") && d.Version == next(d.Last) && d.CI == "success" && len(d.Pulls) > 0 && len(d.Skip)+len(d.Red) == 0, "Decisión de release no válida")
	return d
}
func prepare(d decision) {
	require(string(read("VERSION")) == d.Last[1:]+"\n", "VERSION inesperada")
	digest := publishedDigest(d.Last)
	text := string(read("CHANGELOG.md"))
	at := strings.Index(text, "\n## ")
	if at < 0 {
		at = len(text) - 1
	}
	entry := "## " + d.Version + " — " + time.Now().UTC().Format(time.DateOnly) + "\n\nActualizaciones de Renovate validadas por la CI. La imagen de retorno corresponde a " + d.Last + ".\n\n- " + strings.Join(d.Pulls, "\n- ") + "\n\n"
	write("VERSION", []byte(d.Version+"\n"))
	write(baseline, []byte(digest+"\n"))
	write("CHANGELOG.md", []byte(text[:at+1]+entry+text[at+1:]))
}
func mutation(query string, input object) map[string]json.RawMessage {
	raw := post("graphql", object{"query": query, "variables": object{"input": input}})
	response := decode[struct {
		Errors []object
		Data   map[string]json.RawMessage
	}](raw)
	require(len(response.Errors) == 0 && response.Data != nil, "GitHub no aceptó la operación de release")
	return response.Data
}
func openPull(d decision) {
	branch, title := "release/v"+d.Version, "Preparar v"+d.Version
	require(string(read("VERSION")) == d.Version+"\n" && string(read(baseline)) == publishedDigest(d.Last)+"\n", "Los archivos de publicación no están preparados")
	additions := []object{}
	for _, path := range releaseFiles {
		additions = append(additions, object{"path": path, "contents": base64.StdEncoding.EncodeToString(read(path))})
	}
	body := "Actualizaciones de Renovate desde " + d.Last + "\n\n- " + strings.Join(d.Pulls, "\n- ")
	if len(d.Outside) > 0 {
		body += "\n\nOtros cambios ajenos a la imagen\n\n- " + strings.Join(d.Outside, "\n- ")
	}
	post(baseAPI+"/git/refs", object{"ref": "refs/heads/" + branch, "sha": d.Head})
	created := mutation("mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}", object{
		"branch": object{"repositoryNameWithOwner": repo, "branchName": branch}, "message": object{"headline": title, "body": body}, "expectedHeadOid": d.Head, "fileChanges": object{"additions": additions}})
	oid := decode[struct{ Commit struct{ Oid string } }](created["createCommitOnBranch"]).Commit.Oid
	require(shaRE.MatchString(oid), "GitHub no devolvió el commit esperado")
	p := decode[pull](post(baseAPI+"/pulls", object{"title": title, "head": branch, "base": "main", "body": body}))
	post(fmt.Sprintf("%s/issues/%d/labels", baseAPI, p.Number), object{"labels": []string{autoLabel}})
	mutation("mutation($input:EnablePullRequestAutoMergeInput!){enablePullRequestAutoMerge(input:$input){clientMutationId}}", object{"pullRequestId": p.Node, "mergeMethod": "SQUASH", "expectedHeadOid": oid, "commitHeadline": fmt.Sprintf("%s (#%d)", title, p.Number), "commitBody": body})
	fmt.Println(p.HTML)
}
