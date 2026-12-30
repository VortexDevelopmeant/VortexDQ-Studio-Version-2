import { Button, message, Slider } from 'antd';
import cx from 'classnames';
import { Services } from 'components-react/service-provider';
import React, { PointerEvent, useEffect, useRef, useState } from 'react';
import { $t } from 'services/i18n';
import { cameraShare, MAX_CAMERAS } from 'services/video-editor/picture';
import { IArea, ICamera, IClip, IMedia, makeClip } from 'services/video-editor/project';
import { fileUrl } from './player';
import { Row } from './Properties';
import styles from './VideoEditor.m.less';

/** Smaller boxes are clicks and not cameras */
const SMALLEST = 0.03;

/** The user draws a box around every webcam, or lets Studio find them */
export function CameraPicker(p: {
  media: IMedia;
  value: ICamera[];
  onChange: (cameras: ICamera[]) => void;
}) {
  const { media, value, onChange } = p;
  const [picture, setPicture] = useState('');
  const [drawing, setDrawing] = useState<IArea | null>(null);
  const [chosen, setChosen] = useState(-1);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let mounted = true;
    Services.VideoEditorService.actions.return
      .getThumbnails(media)
      .then(files => mounted && setPicture(files[Math.floor(files.length / 2)] ?? ''))
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [media.path]);

  function draw(e: PointerEvent<HTMLDivElement>) {
    if (!box.current || e.button !== 0) return;
    const { left, top, width, height } = box.current.getBoundingClientRect();
    const inside = (part: number) => Math.min(1, Math.max(0, part));
    const at = (x: number, y: number) => [inside((x - left) / width), inside((y - top) / height)];
    const [x, y] = at(e.clientX, e.clientY);
    let area: IArea | null = null;
    const move = (event: globalThis.PointerEvent) => {
      const [x2, y2] = at(event.clientX, event.clientY);
      area = {
        x: Math.min(x, x2),
        y: Math.min(y, y2),
        width: Math.abs(x2 - x),
        height: Math.abs(y2 - y),
      };
      setDrawing(area);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      setDrawing(null);
      if (area && area.width > SMALLEST && area.height > SMALLEST) {
        // A box that was clicked before is drawn again
        const isNew = chosen < 0;
        if (isNew && value.length >= MAX_CAMERAS) {
          message.info($t('There is room for %{max} cameras.', { max: MAX_CAMERAS }));
          return;
        }
        const drawn = area;
        onChange(isNew ? [...value, drawn] : value.map((old, i) => (i === chosen ? drawn : old)));
        setChosen(-1);
        return;
      }
      const clicked = value.findIndex(
        camera =>
          x >= camera.x &&
          x <= camera.x + camera.width &&
          y >= camera.y &&
          y <= camera.y + camera.height,
      );
      setChosen(clicked === chosen ? -1 : clicked);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  function move(by: number) {
    const cameras = [...value];
    const [camera] = cameras.splice(chosen, 1);
    cameras.splice(chosen + by, 0, camera);
    onChange(cameras);
    setChosen(chosen + by);
  }

  const place = ({ x, y, width, height }: IArea) => ({
    left: `${x * 100}%`,
    top: `${y * 100}%`,
    width: `${width * 100}%`,
    height: `${height * 100}%`,
  });
  return (
    <>
      <p>
        {chosen < 0
          ? $t('Draw a box around every camera. Click a box to change it.')
          : $t('Draw camera %{number} again, or remove it.', { number: chosen + 1 })}
      </p>
      <div
        className={styles.area}
        ref={box}
        onPointerDown={draw}
        data-name="editor-cameras"
        style={{ aspectRatio: `${media.width} / ${media.height}` }}
      >
        {picture && <img src={fileUrl(picture)} alt="" draggable={false} />}
        {value.map((camera, i) => (
          <div
            key={i}
            className={cx({ [styles.chosenCamera]: i === chosen })}
            style={place(camera)}
          >
            {i + 1}
          </div>
        ))}
        {drawing && <div style={place(drawing)} />}
      </div>
      {chosen >= 0 && chosen < value.length && (
        <div>
          <Button size="small" disabled={!chosen} onClick={() => move(-1)}>
            {$t('Earlier')}
          </Button>
          <Button size="small" disabled={chosen === value.length - 1} onClick={() => move(1)}>
            {$t('Later')}
          </Button>
          <Button
            size="small"
            danger
            onClick={() => {
              onChange(value.filter((_, i) => i !== chosen));
              setChosen(-1);
            }}
          >
            {$t('Remove')}
          </Button>
        </div>
      )}
    </>
  );
}

type TPlaces = Pick<IClip, 'cameras' | 'cameraSize' | 'camerasBelow'>;

/** The cameras, and how they are placed */
export function CameraSettings(p: {
  clip: TPlaces & { media: IMedia; start?: number; end?: number };
  onChange: (patch: Partial<TPlaces>, name?: string) => void;
}) {
  const { clip, onChange } = p;
  const { cameras, cameraSize, camerasBelow, media } = clip;
  const [isLooking, setIsLooking] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);

  async function find() {
    setIsLooking(true);
    try {
      const whole = makeClip('', media);
      const { start = whole.start, end = whole.end } = clip;
      const wanted = { ...whole, start, end };
      const found = await Services.VideoEditorService.actions.return.findCameras(wanted);
      if (found.length) onChange({ cameras: found });
      else message.info($t('No cameras were found. Draw a box around each one.'));
    } catch (e: unknown) {
      message.error((e as Error).message);
    }
    if (mounted.current) setIsLooking(false);
  }

  // The first time nobody wants to press a button for this
  useEffect(() => {
    if (!cameras.length) find();
  }, [media.path]);

  const share = cameraShare({ ...makeClip('', media), cameras, cameraSize });
  return (
    <>
      <Button loading={isLooking} onClick={find} data-name="editor-find-cameras">
        {isLooking ? $t('Looking for cameras') : $t('Find the cameras')}
      </Button>
      <CameraPicker
        media={media}
        value={cameras}
        onChange={value => onChange({ cameras: value })}
      />
      <Row label={$t('Size of the cameras: %{percent}%', { percent: Math.round(share * 100) })}>
        <Slider
          value={share}
          min={0.15}
          max={0.7}
          step={0.01}
          tooltipVisible={false}
          onChange={(value: number) => onChange({ cameraSize: value }, 'cameraSize')}
        />
      </Row>
      <Row label={$t('Cameras below the game')}>
        <input
          type="checkbox"
          checked={camerasBelow}
          onChange={e => onChange({ camerasBelow: e.target.checked })}
        />
      </Row>
    </>
  );
}
