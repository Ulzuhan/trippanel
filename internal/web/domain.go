package web

func bodyLimit(path string) int64 {
	switch path {
	case "/oauth/token", "/oauth/register":
		return 8192
	case "/api/auth/backchannel":
		return 65536
	default:
		return 6 << 20
	}
}
