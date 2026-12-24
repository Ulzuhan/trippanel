package domain

import "strings"

const accessChanged = "Los permisos han cambiado. Vuelve a abrir el grupo."

func (q *Request) tripMembers(owner bool) []M {
	if !owner {
		return q.Rows("SELECT id,name,role,session IS NOT NULL AS joined FROM members WHERE trip=? ORDER BY rowid", q.Trip)
	}
	return q.Rows(`SELECT m.id,m.name,m.role,m.session IS NOT NULL AS joined,
        m.invite IS NOT NULL AS invited,a.former IS NOT NULL AS withdrawn,coalesce(a.version,0) AS accessVersion
        FROM members m LEFT JOIN member_access a ON a.trip=m.trip AND a.member=m.id
        WHERE m.trip=? ORDER BY m.rowid`, q.Trip)
}

func (q *Request) checkedAccess(id string) M {
	row := q.One(`SELECT m.session, m.invite IS NOT NULL AS invited,a.former,coalesce(a.version,0) AS revision
        FROM members m LEFT JOIN member_access a ON a.trip=m.trip AND a.member=m.id
        WHERE m.trip=? AND m.id=?`, q.Trip, id)
	if row == nil || id == q.Member["id"] || version(q.Data) != num(row["revision"]) {
		fail(409, accessChanged)
	}
	return row
}

// Only the owner may detach an identity. Never delete or reassign the person's
// bookings, imports or history. Per-trip grants and delivery queues end here.
// Account-wide credentials always recheck membership and continue on other trips.
func (q *Request) changeAccess() M {
	q.Owner()
	id := field(q.Data, "member", 160, true)
	row := q.checkedAccess(id)
	switch field(q.Data, "action", 20, true) {
	case "cancel":
		if !truth(row["invited"]) || row["session"] != nil {
			fail(409, accessChanged)
		}
		q.Exec("UPDATE members SET invite=NULL WHERE trip=? AND id=?", q.Trip, id)
	case "withdraw":
		account := row["session"]
		if account == nil {
			fail(409, accessChanged)
		}
		q.Exec("UPDATE members SET session=NULL,invite=NULL WHERE trip=? AND id=?", q.Trip, id)
		q.Exec("UPDATE member_access SET former=? WHERE trip=? AND member=?", account, q.Trip, id)
		q.Exec("DELETE FROM login_attempts WHERE state IN (SELECT state FROM assistant_authorizations WHERE trip=? AND principal=?)", q.Trip, account)
		grants := q.Rows("SELECT * FROM assistant_credentials WHERE trip=? AND principal=? AND sealed IS NOT NULL", q.Trip, account)
		q.Exec("DELETE FROM assistant_credentials WHERE trip=? AND principal=?", q.Trip, account)
		for _, table := range strings.Fields("assistant_keys email_subscriptions push_subscriptions imap_sources mail_aliases mail_rules") {
			q.Exec("DELETE FROM "+table+" WHERE trip=? AND member=?", q.Trip, id)
		}
		if len(grants) > 0 {
			q.Reopen(func() { q.App.Auth.CloseGrants(grants) })
		}
	case "restore":
		account := row["former"]
		if account == nil || row["session"] != nil || q.One("SELECT 1 FROM members WHERE trip=? AND session=?", q.Trip, account) != nil {
			fail(409, accessChanged)
		}
		q.Exec("UPDATE member_access SET former=NULL WHERE trip=? AND member=?", q.Trip, id)
		q.Exec("UPDATE members SET session=? WHERE trip=? AND id=?", account, q.Trip, id)
	default:
		fail(400, "Permiso no válido.")
	}
	return M{}
}

// Send a lightweight invalidation to affected members only. No document name,
// credential or list of other readers is needed to refresh an open reservation.
func (q *Request) documentVersion() int {
	return num(q.One("SELECT documents FROM member_access WHERE trip=? AND member=?", q.Trip, q.Member["id"])["documents"])
}

func (q *Request) notifyDocumentAccess(old []string, current []string) {
	seen := map[string]bool{}
	for _, list := range [][]string{old, current, {str(q.Member["id"])}} {
		for _, id := range list {
			if !seen[id] {
				q.Exec(`INSERT INTO member_access(trip,member,version,documents)
                     SELECT trip,id,0,1 FROM members WHERE trip=? AND id=?
                     ON CONFLICT(trip,member) DO UPDATE SET documents=documents+1`, q.Trip, id)
				seen[id] = true
			}
		}
	}
}
