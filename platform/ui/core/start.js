// Engine, 6 of 6: the start. It ends the script: every file of pages/ and drive/ has registered itself by now.

// Installs the override and keeps the cause of a failure: Drive then starts as Ubiquiti wrote it.
function start() {
  state.waiting = false;
  try {
    install();
  } catch (error) {
    report(state, "override not installed", error);
  }
}

try {
  whenDriveRuns(start);
} catch (error) {
  report(state, "override not installed", error);
}
