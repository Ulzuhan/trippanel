package domain

// Keep the list and the open receipt consistent. Only count additional
// sources in this person's own inbox. A shared proposal is not permission to
// see the other travelers' receipts, addresses, filenames or message IDs.
const receiptStatus = `CASE
 WHEN m.booking IS NOT NULL AND (b.id IS NULL OR b.cancelled) THEN 'cancelled'
 WHEN m.state='proposal' AND c.status IN ('applied','closed') THEN c.status
 ELSE m.state END AS stage,
 a.origin,COALESCE(a.repeats,0) AS repeats,a.last_received AS lastReceived,a.last_origin AS lastOrigin,
 CASE WHEN c.status='applied' THEN b.revision>c.base+1
      WHEN c.status IN ('pending','recorded') THEN b.revision>c.base ELSE 0 END AS historical`

const relatedSourceCount = `, (SELECT count(*) FROM mail_receipts other WHERE other.trip=m.trip AND other.change_id=m.change_id
    AND other.member=m.member AND other.id<>m.id) AS related`

const receiptJoins = ` FROM mail_receipts m
 LEFT JOIN changes c ON c.trip=m.trip AND c.id=m.change_id
 LEFT JOIN booking_records b ON b.trip=m.trip AND b.id=m.booking
 LEFT JOIN mail_activity a ON a.receipt=m.id
 WHERE m.trip=? AND m.member=?`

func (q *Request) mailHeaders() []M {
	rows := q.Rows(`SELECT m.id,m.subject,m.received,m.booking,m.change_id,m.verified,`+receiptStatus+`,
 CASE WHEN m.change_id IS NULL THEN 0 ELSE count(*) OVER (PARTITION BY m.change_id)-1 END AS related`+receiptJoins+`
 ORDER BY coalesce(a.last_received,m.received) DESC,m.rowid DESC`, q.Trip, q.Member["id"])
	for _, row := range rows {
		row["state"] = row["stage"]
		row["historical"] = truth(row["historical"])
		delete(row, "stage")
	}
	return rows
}

// A changed sender or different occupancy is evidence worth preserving. Only
// share the *decision* when the entire resulting reservation is identical.
func (q *Request) sameMailProposal(row, booking, patch M) string {
	target := jsonText(bookingMerged(booking, patch))
	for _, c := range q.Rows(`SELECT id,patch FROM changes
		WHERE trip=? AND booking=? AND base=? AND status='pending' AND kind='proposal'
		  AND id GLOB 'mail-*' ORDER BY rowid`, q.Trip, row["id"], row["revision"]) {
		prior := unpackCutoff(decode(c["patch"]))
		if jsonText(bookingMerged(booking, prior)) == target {
			return str(c["id"])
		}
	}
	return ""
}
