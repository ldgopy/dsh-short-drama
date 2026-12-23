"""Local, offline lip landmarks. Do not assume left/right identity if a face is lost."""
import json
import math
import sys

import cv2
import mediapipe as mp


def track(file, count):
    cap = cv2.VideoCapture(file)
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not cap.isOpened() or not 1 <= fps <= 120:
        raise ValueError("Cannot open video")
    result, brows = [], []
    try:
        with mp.solutions.face_mesh.FaceMesh(max_num_faces=count, min_detection_confidence=.42,
                                              min_tracking_confidence=.5) as detector:
            while len(result) < 16 * fps:
                ok, frame = cap.read()
                if not ok:
                    break
                h, w = frame.shape[:2]
                faces = detector.process(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
                measurements = []
                for face in faces.multi_face_landmarks or []:
                    def point(index):
                        p = face.landmark[index]
                        return p.x * w, p.y * h
                    width = math.dist(point(61), point(291))
                    if width < 14:
                        continue
                    separation = math.dist(point(13), point(14))
                    eye_span = math.dist(point(33), point(263))
                    gap = (math.dist(point(105), point(159)) + math.dist(point(334), point(386))) / 2
                    measurements.append((point(1)[0], round(separation / width, 4),
                                         round(gap / max(eye_span, 1), 4)))
                ordered = sorted(measurements) if len(measurements) == count else []
                result.append([r for _, r, _ in ordered])
                brows.append([r for _, _, r in ordered])
    finally:
        cap.release()
    return {"fps": fps, "values": result, "brows": brows}


if __name__ == "__main__":
    if sys.argv[1] == "--check":
        assert mp.solutions.face_mesh.FaceMesh
    elif sys.argv[1] == "--server":
        sys.stdin.reconfigure(encoding="utf-8")
        for line in sys.stdin:
            try:
                request = json.loads(line)
                print(json.dumps(track(request["file"], request["count"])), flush=True)
            except Exception:
                print("null", flush=True)
    else:
        print(json.dumps(track(sys.argv[1], int(sys.argv[2]))))
