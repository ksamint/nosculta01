use std::{
    env,
    fs::{self, OpenOptions},
    io::{Read, Write},
    process::ExitCode,
};
use wxmini_adapt::{adapt, Grouping, Options};

const USAGE: &str = "wxmini_adapt INPUT.glb OUTPUT.json [--medium N] [--low N] [--prefix CHAR | --single] [--anchors]";
const MAX_BYTES: u64 = 32 * 1024 * 1024;

fn run() -> Result<(), String> {
    let mut args = env::args_os().skip(1);
    let input = args.next().ok_or(USAGE)?;
    if input == "--help" || input == "-h" {
        println!(
            "{USAGE}\nDefault scene budgets: 25000 medium / 10000 low. Output must be a new file."
        );
        return Ok(());
    }
    let output = args.next().ok_or(USAGE)?;
    let mut opts = Options::default();
    while let Some(flag) = args.next() {
        let mut value = || args.next().and_then(|s| s.into_string().ok()).ok_or(USAGE);
        match flag.to_str() {
            Some("--anchors") => opts.anchors = true,
            Some("--low") => opts.low = value()?.parse().map_err(|_| "invalid --low")?,
            Some("--medium") => opts.medium = value()?.parse().map_err(|_| "invalid --medium")?,
            Some("--single") if matches!(opts.grouping, Grouping::Root) => {
                opts.grouping = Grouping::Single
            }
            Some("--prefix") if matches!(opts.grouping, Grouping::Root) => {
                opts.grouping = Grouping::Prefix(
                    value()?
                        .parse()
                        .map_err(|_| "expected a single separator character")?,
                )
            }
            _ => return Err(USAGE.into()),
        }
    }
    let mut bytes = Vec::new();
    fs::File::open(input)
        .and_then(|f| f.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("input: {e}"))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("input exceeds 32 MiB".into());
    }
    let scene = adapt(&bytes, opts)?;
    let data = serde_json::to_vec(&scene).map_err(|e| e.to_string())?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&output)
        .map_err(|e| format!("output: {e}"))?;
    if let Err(e) = file.write_all(&data) {
        drop(file);
        let _ = fs::remove_file(&output);
        return Err(format!("output: {e}"));
    }
    let medium: usize = scene
        .groups
        .iter()
        .flat_map(|g| &g.medium)
        .map(|c| c.triangles)
        .sum();
    let low: usize = scene
        .groups
        .iter()
        .flat_map(|g| &g.low)
        .map(|c| c.triangles)
        .sum();
    println!(
        "groups={} medium={medium} low={low} parts={} mediumParts={} lowParts={} bytes={}",
        scene.groups.len(),
        scene.groups.iter().map(|g| g.parts).sum::<usize>(),
        scene.groups.iter().map(|g| g.medium_parts).sum::<usize>(),
        scene.groups.iter().map(|g| g.low_parts).sum::<usize>(),
        data.len()
    );
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("wxmini_adapt: {e}");
            ExitCode::FAILURE
        }
    }
}
