import test from 'ava';
import { cameraSourceSettings, cleanCameraAddress } from '../../app/services/live-cameras/address';

test('accepts addresses of cameras, and nothing else', t => {
  for (const good of [
    'rtsp://192.168.1.20/stream',
    ' rtsp://admin:pass@cam.local:554/h264 ',
    'srt://10.0.0.5:9000?mode=caller',
    'http://192.168.1.30:8080/video',
  ]) {
    t.is(cleanCameraAddress(good), good.trim());
  }
  for (const bad of [
    '',
    'camera',
    'C:\\video.mp4',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'rtsp://a b',
  ]) {
    t.is(cleanCameraAddress(bad), '', bad);
  }
});

test('keeps trying to reach the camera, and only uses TCP for RTSP', t => {
  const rtsp = cameraSourceSettings('rtsp://cam/1');
  t.false(rtsp.is_local_file as boolean);
  t.true((rtsp.reconnect_delay_sec as number) > 0);
  t.is(rtsp.ffmpeg_options, 'rtsp_transport=tcp');
  t.is(cameraSourceSettings('srt://cam:1').ffmpeg_options, '');
});
