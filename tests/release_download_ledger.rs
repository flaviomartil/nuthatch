//! E6: `scripts/release-fetch.sh` records our own fetches and `scripts/release-downloads.sh`
//! subtracts them from GitHub's counters. Both run against a fake `gh`.
#![cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::Command;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn fake_gh(dir: &std::path::Path, body: &str) {
    let bin = dir.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let p = bin.join("gh");
    std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn run(script: &str, dir: &std::path::Path, args: &[&str]) -> std::process::Output {
    let path = format!(
        "{}:{}",
        dir.join("bin").display(),
        std::env::var("PATH").unwrap()
    );
    Command::new(root().join(script))
        .args(args)
        .env("PATH", path)
        .env("NUTHATCH_INTERNAL_LEDGER", dir.join("l.tsv"))
        .env("NUTHATCH_DOWNLOADS_DIR", dir.join("out"))
        .output()
        .unwrap()
}

#[test]
fn ours_are_subtracted_from_the_github_total() {
    let d = tempfile::tempdir().unwrap();
    fake_gh(
        d.path(),
        "case \"$*\" in *releases*) echo 10; echo 5;; esac",
    );
    let first = run("scripts/release-downloads.sh", d.path(), &[]);
    assert!(first.status.success());

    // two of our fetches (a tarball and its sidecar: only the tarball counts), then 7 more downloads
    let f = run(
        "scripts/release-fetch.sh",
        d.path(),
        &[
            "ci",
            "v1",
            "-p",
            "nuthatch-x.tar.gz",
            "-p",
            "nuthatch-x.tar.gz.sha256",
        ],
    );
    assert!(f.status.success());
    assert!(String::from_utf8_lossy(&f.stderr).contains("release-fetch: role=ci"));
    fake_gh(d.path(), "echo 20; echo 2");
    let out = run("scripts/release-downloads.sh", d.path(), &[]);
    assert!(out.status.success());
    let line = String::from_utf8_lossy(&out.stdout);
    let cols: Vec<&str> = line.trim().split('\t').collect();
    assert_eq!(&cols[1..], ["7", "1", "6"], "{line}");
}
