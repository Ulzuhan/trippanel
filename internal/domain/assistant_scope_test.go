package domain

import (
	"strings"
	"testing"
)

func TestTripCredentialCanOnlyShrink(t *testing.T) {
	lab := assistantLab(t)
	trip := str(lab.call(t, "/api/demo", M{}, 200)["id"])
	other := str(lab.call(t, "/api/trips", M{"name": "Alex", "title": "Prueba", "date": "2027-02-01", "timezone": "Europe/Madrid"}, 200)["id"])
	path := "/api/trips/" + trip + "/credentials"
	original := []string{"contribute", "read", "review"}
	create := M{"label": "Organizador", "scopes": original}
	key := lab.call(t, path, create, 200)
	global := lab.call(t, "/api/credentials", create, 200)
	route := "/" + str(key["id"]) + "/reduce"
	data := M{"previous": original, "scopes": []string{"read", "contribute"}}
	lab.call(t, path+route, data, 400)
	data["confirmed"] = true
	// Global and other trips are never changed from a trip-specific form.
	lab.call(t, "/api/credentials"+route, data, 400)
	lab.call(t, "/api/trips/"+other+"/credentials"+route, data, 404)
	lab.call(t, path+"/"+str(global["id"])+"/reduce", data, 404)
	lab.call(t, path+route, data, 200)
	lab.call(t, path+route, data, 200)
	data["scopes"] = []string{"read"}
	lab.call(t, path+route, data, 409)
	data["previous"] = []string{"contribute", "read"}
	lab.call(t, path+route, data, 200)
	data["previous"] = []string{"read"}
	for _, scopes := range [][]string{{}, {"read", "contribute"}, {"manage"}, {"delete"}, {"review"}} {
		data["scopes"] = scopes
		lab.call(t, path+route, data, 403)
	}
	list := M{"id": 1, "jsonrpc": "2.0", "method": "tools/list"}
	tools, resp := lab.request("/mcp", list, str(key["token"]))
	if resp.Code != 200 || len(arr(obj(tools["result"])["tools"])) != 3 {
		t.Fatal("list not narrowed")
	}
	denied, resp := lab.request("/mcp", M{"id": 2, "jsonrpc": "2.0", "method": "tools/call", "params": M{"name": "import_email", "arguments": M{}}}, str(key["token"]))
	if resp.Code != 200 || !truth(obj(denied["result"])["isError"]) || !strings.Contains(jsonText(denied), "permiso") {
		t.Fatal("import not denied")
	}
	for range 2 {
		lab.call(t, path+"/"+str(key["id"])+"/revoke", M{}, 200)
	}
	if _, resp = lab.request("/mcp", list, str(key["token"])); resp.Code != 401 {
		t.Fatal("revoked key works")
	}
	if tools, resp = lab.request("/mcp", list, str(global["token"])); resp.Code != 200 || !strings.Contains(jsonText(tools), "approve_change") {
		t.Fatal("unrelated credential affected")
	}
}
