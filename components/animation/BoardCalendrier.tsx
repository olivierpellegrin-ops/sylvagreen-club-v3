"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { moveDealAction } from "@/app/animation/calendrier/actions";

// Calendrier des affaires 10 ans (maquette BO-13) : plan de travail
// interactif. Chaque affaire est une barre de durée posée sur l'axe
// des 10 ans de la simulation ; les barres d'affaires sans position
// prise se déplacent au glisser (un relâchement s'aligne sur le
// jalon d'apparition le plus proche, la barre et son échéancier
// suivent l'origine), le double-clic ouvre la description de
// l'affaire. Le composant rend aussi la carte « Contraintes
// vérifiées en direct » passée par la page server.

interface BoardSeg {
  leftPct: number;
  widthPct: number;
  cls: string;
  title: string;
}

interface BoardLane {
  dealId: string;
  label: string;
  leftPct: number;
  widthPct: number;
  cc: boolean;
  movable: boolean;
  lockedNote: string;
  appearAtStep: number;
  segs: BoardSeg[];
  descTitle: string;
  descLines: string[];
}

interface BoardJalon {
  leftPct: number;
  label: string;
  gold: boolean;
}

interface DragState {
  id: string;
  startLeftPct: number;
  leftPct: number;
  widthPct: number;
  startX: number;
}

export default function BoardCalendrier({
  lanes,
  jalons,
  years,
  zoneResoLeftPct,
  zoneResoLabel,
  horizonMonths,
  stepDurationMonths,
  constraints,
}: {
  lanes: BoardLane[];
  jalons: BoardJalon[];
  years: string[];
  zoneResoLeftPct: number;
  zoneResoLabel: string;
  horizonMonths: number;
  stepDurationMonths: number;
  constraints: ReactNode;
}) {
  const router = useRouter();
  const boardRef = useRef<HTMLDivElement | null>(null);
  const descRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);

  // Glisser : suivi global tant que le bouton est tenu.
  useEffect(() => {
    if (drag === null) return;
    const onMove = (ev: MouseEvent) => {
      const width = boardRef.current?.clientWidth ?? 1;
      const delta = ((ev.clientX - drag.startX) / width) * 100;
      const maxLeft = 100 - drag.widthPct;
      const next = Math.max(0, Math.min(maxLeft, drag.startLeftPct + delta));
      setDrag({ ...drag, leftPct: next });
    };
    const onUp = () => {
      const lane = lanes.find((l) => l.dealId === drag.id);
      if (lane) {
        // Alignement sur le jalon d'apparition le plus proche.
        const step = Math.max(
          0,
          Math.min(
            4,
            Math.round(
              (drag.leftPct / 100) * (horizonMonths / stepDurationMonths)
            )
          )
        );
        if (step !== lane.appearAtStep) {
          moveDealAction(lane.dealId, step).then((res) => {
            if (res.ok) {
              setMoveError(null);
            } else {
              setMoveError(res.error ?? "Déplacement refusé.");
            }
            router.refresh();
          });
        }
      }
      setDrag(null);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [drag, lanes, horizonMonths, stepDurationMonths, router]);

  // La description s'ouvre au double-clic : on l'amène à l'écran.
  useEffect(() => {
    if (selectedId !== null) {
      descRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [selectedId]);

  const selected = lanes.find((l) => l.dealId === selectedId) ?? null;

  return (
    <>
      <div className="card board-card">
        <div className="board" ref={boardRef}>
          <div className="years">
            {years.map((year) => (
              <span key={year}>{year}</span>
            ))}
          </div>
          {jalons.map((jalon) => (
            <div
              key={jalon.label}
              className={`gline${jalon.gold ? " gold" : ""}`}
              style={{ left: `${jalon.leftPct}%` }}
            >
              <b>{jalon.label}</b>
            </div>
          ))}
          <div
            className="zone-reso"
            style={{ left: `${zoneResoLeftPct}%` }}
            data-l={zoneResoLabel}
          ></div>
          <div className="lanes">
            {lanes.map((lane) => {
              const dragging = drag !== null && drag.id === lane.dealId;
              const leftPct = dragging ? drag.leftPct : lane.leftPct;
              return (
                <div className="lane" key={lane.dealId}>
                  <div
                    className={`bar-el${lane.cc ? " cc" : ""}${
                      lane.movable ? " movable" : " locked"
                    }${dragging ? " dragging" : ""}`}
                    style={{ left: `${leftPct}%`, width: `${lane.widthPct}%` }}
                    onMouseDown={(e) => {
                      if (!lane.movable || e.button !== 0 || e.detail > 1) {
                        return;
                      }
                      e.preventDefault();
                      setDrag({
                        id: lane.dealId,
                        startLeftPct: lane.leftPct,
                        leftPct: lane.leftPct,
                        widthPct: lane.widthPct,
                        startX: e.clientX,
                      });
                    }}
                    onDoubleClick={() => setSelectedId(lane.dealId)}
                    title={
                      lane.movable
                        ? "Glisser pour changer le jalon d'apparition · double-clic pour la description"
                        : lane.lockedNote
                    }
                  >
                    {lane.segs.map((seg, index) => (
                      <i
                        key={index}
                        className={seg.cls}
                        style={{
                          left: `${seg.leftPct}%`,
                          width: `${seg.widthPct}%`,
                        }}
                        title={seg.title}
                      ></i>
                    ))}
                    <span className="lab">{lane.label}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <p className="board-note">
          Les barres sans souscription se déplacent au glisser (un pas = un
          jalon d&apos;apparition) ; double-cliquez pour la description. Le
          début de la barre = apparition de l&apos;affaire au catalogue ; la
          barre couvre fabrication, acomptes, loyers et closing. Au-delà de
          T4 (ligne dorée), la zone hachurée est la résolution automatique :
          aucune affaire ne peut y démarrer, elles y terminent.
        </p>
        {moveError !== null ? (
          <p className="board-error">{moveError}</p>
        ) : null}
      </div>

      <div className="grid2">
        <div
          className="card desc-card"
          ref={descRef}
          style={{ display: selected !== null ? "block" : "none" }}
        >
          <div className="row">
            <h2 className="card-t" style={{ margin: 0 }}>
              {selected !== null ? selected.descTitle : ""}
            </h2>
            <button
              type="button"
              className="bo-btn ghost small"
              onClick={() => setSelectedId(null)}
            >
              Fermer
            </button>
          </div>
          {selected !== null ? (
            <div className="desc-body">
              {selected.descLines.map((line, index) => (
                <p key={index}>{line}</p>
              ))}
            </div>
          ) : null}
        </div>
        {constraints}
      </div>
    </>
  );
}
