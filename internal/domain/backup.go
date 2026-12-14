package domain

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"modernc.org/sqlite"
)

const schemaCheck = "SELECT t.id,m.role,b.revision,d.content,c.status,n.change_id,s.id FROM trips t,members m,bookings b,documents d,changes c,notices n,sessions s LIMIT 0"

func checkDestination(name string) error {
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		path := name + suffix
		if _, err := os.Lstat(path); !os.IsNotExist(err) {
			return fmt.Errorf("elige un destino nuevo, no se puede usar %s", path)
		}
	}
	return nil
}

// CopyDatabase publishes the snapshot atomically, after validating the copy.
// A restore must not bring back invitations, grants or notification deliveries.
func CopyDatabase(source, destination string, restore bool) error {
	if source == "" || destination == "" {
		return errors.New("indica origen y destino")
	}
	if err := checkDestination(destination); err != nil {
		return err
	}
	absolute, err := filepath.Abs(source)
	if err != nil {
		return err
	}
	dsn := (&url.URL{Scheme: "file", Path: absolute}).String() + "?mode=ro&_pragma=trusted_schema(OFF)&_pragma=busy_timeout(10000)"
	original, err := sql.Open("sqlite", dsn)
	if err != nil {
		return err
	}
	defer original.Close()
	conn, err := original.Conn(context.Background())
	if err != nil {
		return err
	}
	defer conn.Close()
	parent := filepath.Dir(destination)
	work, err := os.MkdirTemp(parent, ".trippanel-backup-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	file := filepath.Join(work, "snapshot")
	err = conn.Raw(func(raw any) error {
		backup, err := raw.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		}).NewBackup(file)
		if err != nil {
			return err
		}
		for {
			more, err := backup.Step(256)
			if err != nil || !more {
				return errors.Join(err, backup.Finish())
			}
		}
	})
	if err != nil {
		return err
	}
	if err = verifyCopy(file, restore); err != nil {
		return err
	}
	if err = os.Chmod(file, 0600); err != nil {
		return err
	}
	snap, err := os.Open(file)
	if err != nil {
		return err
	}
	defer snap.Close()
	if err = snap.Sync(); err != nil {
		return err
	}
	if err = checkDestination(destination); err != nil {
		return err
	}
	if err = os.Link(file, destination); err != nil {
		return err
	}
	directory, err := os.Open(parent)
	if err != nil {
		return err
	}
	defer directory.Close()
	return directory.Sync()
}
func verifyCopy(path string, restore bool) error {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err = db.Exec("PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE;" + schemaCheck); err != nil {
		return err
	}
	var integrity string
	if err = db.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
		return errors.New("la copia no supera la comprobación de integridad")
	}
	var n int
	if err = db.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&n); err != nil || n != 0 {
		return errors.New("la copia contiene referencias inválidas")
	}
	if !restore {
		return nil
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("UPDATE trips SET share=NULL WHERE share IS NOT NULL;UPDATE members SET invite=NULL WHERE invite IS NOT NULL"); err != nil {
		return err
	}
	for _, table := range strings.Fields("mcp_grants mcp_clients assistant_keys assistant_credentials assistant_account_requests assistant_authorizations mail_aliases mail_rules imap_sources push_outbox push_subscriptions account_sessions login_attempts email_outbox email_subscriptions notification_languages") {
		if err = tx.QueryRow("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name=?", table).Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			if _, err = tx.Exec("DELETE FROM " + table); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}
