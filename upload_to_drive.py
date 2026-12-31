#!/usr/bin/env python3
"""Validated Google Drive adapter for the task form."""
import json, os, re, subprocess, sys
from datetime import datetime, timezone
from pathlib import Path

SCRIPTS_DIR = os.environ.get("GOOGLE_WORKSPACE_SCRIPTS", r"C:\Users\user\AppData\Local\hermes\skills\productivity\google-workspace\scripts")
GOOGLE_API = os.path.join(SCRIPTS_DIR, "google_api.py")
SEGMENT_RE = re.compile(r"^[^\\/\x00.][^\\/\x00]{0,119}$")
TASK_RE = re.compile(r"^\d{7,8}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}(?:-\d{2})?$")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{5,200}$")

def fail(error): return {"success": False, "error": error}
def segment(value, label):
    if not isinstance(value, str) or not SEGMENT_RE.fullmatch(value.strip()): raise ValueError(f"Invalid {label}")
    return value.strip()
def task_id(value):
    if not isinstance(value, str) or not TASK_RE.fullmatch(value): raise ValueError("Invalid task ID")
    return value
def date_value(value):
    if not isinstance(value, str) or not DATE_RE.fullmatch(value): raise ValueError("Invalid date")
    return value

def run_cmd(cmd):
    try: result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    except Exception as exc: return fail(str(exc))
    if result.returncode != 0: return fail(result.stderr.strip() or f"Exit code {result.returncode}")
    try: return {"success": True, "data": json.loads(result.stdout.strip())}
    except json.JSONDecodeError: return fail("Drive API returned invalid JSON")

def get_or_create_folder(parent_id, folder_name):
    folder_name = segment(folder_name, "folder name")
    query = f"'{parent_id}' in parents and mimeType='application/vnd.google-apps.folder' and name='{folder_name.replace(chr(39), chr(92)+chr(39))}' and trashed=false"
    res = run_cmd([sys.executable, GOOGLE_API, 'drive', 'search', query, '--raw-query'])
    if not res["success"]: return res
    for folder in res["data"]:
        if folder.get("name") == folder_name: return {"success": True, "folderId": folder["id"]}
    res = run_cmd([sys.executable, GOOGLE_API, 'drive', 'create-folder', folder_name, '--parent', parent_id])
    return {"success": True, "folderId": res["data"].get("id")} if res["success"] and res["data"].get("id") else fail(res.get("error", "Folder creation failed"))

def ensure_folder_structure(property_name, unit, date, task_ids):
    property_name = segment(property_name, "property"); unit = segment(str(unit), "unit"); date = date_value(date)
    ids = [task_id(x) for x in task_ids if x]
    if not ids: return fail("At least one task ID is required")
    parent = "root"
    for name in (property_name, f"Unit {unit}", date[:7]):
        res = get_or_create_folder(parent, name)
        if not res["success"]: return res
        parent = res["folderId"]
    folders = []
    now = datetime.now(timezone.utc)
    for tid in ids:
        query = f"'{parent}' in parents and mimeType='application/vnd.google-apps.folder' and name contains '{tid}-Trip' and trashed=false"
        res = run_cmd([sys.executable, GOOGLE_API, 'drive', 'search', query, '--raw-query'])
        if not res["success"]: return res
        numbered = []
        for folder in res["data"]:
            match = re.fullmatch(re.escape(tid) + r"-Trip(\d+)", folder.get("name", ""))
            if match:
                numbered.append((int(match.group(1)), folder))
        recent = []
        for number, folder in numbered:
            try:
                modified = datetime.fromisoformat(folder["modifiedTime"].replace("Z", "+00:00"))
                age = (now - modified.astimezone(timezone.utc)).total_seconds()
                if 0 <= age < 24 * 60 * 60:
                    recent.append((modified, number, folder))
            except (KeyError, TypeError, ValueError):
                continue
        if recent:
            _, trip_num, selected = max(recent, key=lambda item: item[0])
            folder_id = selected["id"]
        else:
            trip_num = max((number for number, _ in numbered), default=0) + 1
            trip_name = f"{tid}-Trip{trip_num}"
            made = get_or_create_folder(parent, trip_name)
            if not made["success"]: return made
            folder_id = made["folderId"]
        trip_name = f"{tid}-Trip{trip_num}"
        folders.append({"taskId": tid, "folderId": folder_id, "folderPath": f"{property_name}/Unit {unit}/{date[:7]}/{trip_name}", "tripNumber": trip_num})
    first = folders[0]
    return {"success": True, **first, "folders": folders}

def upload_file(file_path, file_name, folder_path):
    path = Path(file_path)
    if not path.is_file(): return fail("File does not exist")
    file_name = segment(file_name, "file name")
    parts = folder_path.split('/')
    if len(parts) < 4 or any(not p or p in ('.', '..') for p in parts): return fail("Invalid folder path")
    parent = "root"
    for part in parts:
        res = get_or_create_folder(parent, part)
        if not res["success"]: return res
        parent = res["folderId"]
    res = run_cmd([sys.executable, GOOGLE_API, 'drive', 'upload', str(path), '--name', file_name, '--parent', parent])
    if not res["success"]: return res
    file_id = res["data"].get("id")
    if not file_id: return fail("No file ID returned")
    if os.environ.get("DRIVE_SHARE_MODE", "anyone") == "anyone":
        shared = run_cmd([sys.executable, GOOGLE_API, 'drive', 'share', file_id, '--type', 'anyone', '--role', 'reader'])
        if not shared["success"]:
            print(f"WARNING: Upload succeeded but sharing failed: {shared['error']}", file=sys.stderr)
    got = run_cmd([sys.executable, GOOGLE_API, 'drive', 'get', file_id])
    if not got["success"]: return fail(f"Upload succeeded but link lookup failed: {got['error']}")
    return {"success": True, "fileId": file_id, "fileName": file_name, "webViewLink": got["data"].get("webViewLink")}

def batch_upload(folder_path, files):
    if not isinstance(files, list) or not files: return fail("At least one file is required")
    results = []
    for item in files:
        try: result = upload_file(item["filePath"], item["fileName"], folder_path)
        except Exception as exc: result = fail(str(exc))
        metadata = item.get("metadata") or {}
        results.append({"tempId": metadata.get("tempId"), "taskId": metadata.get("taskId"), "type": metadata.get("type"), **result})
    return {"success": all(x.get("success") for x in results), "results": results}

STATE_FILE_NAME = ".task-form-state.json"
STATE_MAX_BYTES = 2 * 1024 * 1024
FOLDER_RE = re.compile(r"^[^/]+/Unit [^/]+/\d{4}-\d{2}/\d{7,8}-Trip\d+$")

def validate_shared_state(state):
    if not isinstance(state, dict): raise ValueError("Invalid shared state")
    if not isinstance(state.get("savedAt"), str) or not state["savedAt"]: raise ValueError("Missing shared state timestamp")
    if not isinstance(state.get("taskStates"), dict): raise ValueError("Invalid shared task states")
    encoded = json.dumps(state, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if len(encoded) > STATE_MAX_BYTES: raise ValueError("Shared state is too large")
    return state

def _state_file(folder_path):
    if not isinstance(folder_path, str) or not FOLDER_RE.fullmatch(folder_path): raise ValueError("Invalid folder path")
    parent = "root"
    for part in folder_path.split('/'):
        res = get_or_create_folder(parent, part)
        if not res["success"]: return res
        parent = res["folderId"]
    return {"success": True, "folderId": parent}

def sync_shared_state(folder_path, state, expected_modified_time=None):
    validate_shared_state(state)
    located = _state_file(folder_path)
    if not located["success"]: return located
    parent = located["folderId"]
    query = f"'{parent}' in parents and name='{STATE_FILE_NAME}' and trashed=false"
    found = run_cmd([sys.executable, GOOGLE_API, 'drive', 'search', query, '--raw-query'])
    if not found["success"]: return found
    files = found["data"]
    current = max(files, key=lambda item: item.get("modifiedTime", "")) if files else None
    if expected_modified_time and current and current.get("modifiedTime") != expected_modified_time:
        return {"success": False, "conflict": True, "error": "Shared state changed in Drive"}
    temp = Path(os.environ.get("TMPDIR", ".")) / f"task-state-{os.getpid()}.json"
    temp.write_bytes(json.dumps(state, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    try:
        uploaded = run_cmd([sys.executable, GOOGLE_API, 'drive', 'upload', str(temp), '--name', STATE_FILE_NAME, '--parent', parent, '--mime-type', 'application/json'])
        if not uploaded["success"]: return uploaded
        if current and current.get("id"):
            old = delete_file(current["id"])
            if not old["success"]: return fail("State uploaded but old state cleanup failed")
        return {"success": True, "savedAt": state["savedAt"], "modifiedTime": uploaded.get("data", {}).get("modifiedTime"), "created": not bool(current)}
    finally:
        try: temp.unlink()
        except OSError: pass

def read_shared_state(folder_path):
    located = _state_file(folder_path)
    if not located["success"]: return located
    query = f"'{located['folderId']}' in parents and name='{STATE_FILE_NAME}' and trashed=false"
    found = run_cmd([sys.executable, GOOGLE_API, 'drive', 'search', query, '--raw-query'])
    if not found["success"]: return found
    files = found["data"]
    if not files: return {"success": True, "found": False}
    current = max(files, key=lambda item: item.get("modifiedTime", ""))
    output = Path(os.environ.get("TMPDIR", ".")) / f"task-state-read-{os.getpid()}.json"
    try:
        downloaded = run_cmd([sys.executable, GOOGLE_API, 'drive', 'download', current["id"], '--output', str(output)])
        if not downloaded["success"]: return downloaded
        state = json.loads(output.read_text(encoding="utf-8"))
        validate_shared_state(state)
        return {"success": True, "found": True, "state": state, "modifiedTime": current.get("modifiedTime")}
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        return fail(str(exc))
    finally:
        try: output.unlink()
        except OSError: pass

def download_media(drive_file_id, output_path):
    if not isinstance(drive_file_id, str) or not ID_RE.fullmatch(drive_file_id): return fail("Invalid Drive file ID")
    output = Path(output_path)
    result = run_cmd([sys.executable, GOOGLE_API, 'drive', 'download', drive_file_id, '--output', str(output)])
    if not result["success"]: return result
    if not output.is_file(): return fail("Drive download did not produce a file")
    return {"success": True, "filePath": str(output), "size": output.stat().st_size}

def delete_file(drive_file_id):
    if not isinstance(drive_file_id, str) or not ID_RE.fullmatch(drive_file_id): return fail("Invalid Drive file ID")
    return run_cmd([sys.executable, GOOGLE_API, 'drive', 'delete', drive_file_id])

def main(argv):
    if len(argv) < 2: return fail("Missing command")
    cmd = argv[1]
    try:
        if cmd == "upload" and len(argv) == 5: return upload_file(argv[2], argv[3], argv[4])
        if cmd == "ensure-folder" and len(argv) == 6: return ensure_folder_structure(argv[2], argv[3], argv[4], argv[5].split(',') if argv[5] else [])
        if cmd == "batch-upload" and len(argv) == 4: return batch_upload(argv[2], json.loads(argv[3]))
        if cmd == "delete" and len(argv) == 3: return delete_file(argv[2])
        if cmd == "download-media" and len(argv) == 4: return download_media(argv[2], argv[3])
        if cmd == "read-state" and len(argv) == 3: return read_shared_state(argv[2])
        if cmd == "write-state" and len(argv) in (4, 5):
            state_path = argv[3]
            with open(state_path, 'r', encoding='utf-8') as f:
                state = json.load(f)
            return sync_shared_state(argv[2], state, argv[4] if len(argv) == 5 else None)
        return fail("Invalid command or arguments")
    except Exception as exc: return fail(str(exc))

if __name__ == "__main__":
    print(json.dumps(main(sys.argv)))
