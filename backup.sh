docker exec vraaghetze-db-1 pg_dumpall -U root | gzip > backups/latest-postgresdump-daily.sql.gz
