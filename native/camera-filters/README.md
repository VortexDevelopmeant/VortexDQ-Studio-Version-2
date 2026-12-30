# Camera filters

An OBS plugin with three filters for webcams, guests and every other picture, and one for voices:

- **Background Removal** (`vortexdq_background_removal`): removes, blurs or replaces the background.
  Runs on the graphics card. The work is done by
  [obs-backgroundremoval](https://github.com/royshil/obs-backgroundremoval) 2.1.0 (GPL-3.0-or-later)
  with the SelfieSegmenter model of Google MediaPipe (Apache-2.0). Only its filter is used: its About
  window needs Qt, which Studio does not have.
- **Face Filters** (`vortexdq_face_filter`): glasses, ears, big eyes and so on, for up to three faces.
  Drawn by `src/face-effect.hpp`. Faces are found with
  [YuNet](https://github.com/ShiqiYu/libfacedetection) (BSD-3-Clause) on a thread of its own.
- **Camera Effects** (`vortexdq_camera_effects`): old video tape, glitch, pixels, comic, neon and so on
  for the whole picture. Drawn by `src/look-filter.cpp`.
- **Voice Effects** (`vortexdq_voice`): a clearer voice, or a deep, high, monster, robot, radio, alien
  or cave voice. The sound is made by `src/voice.hpp`, tested by `test/voice.cpp`:
  `g++ -std=c++20 -O2 test/voice.cpp -o voice && ./voice`

`background-changes.cmake` changes the background removal in three ways: soft edges, an outline that is
evened out over time (`src/steady-mask.hpp`), and a new outline for every frame that changed. The
original keeps the old outline during small movements.

Both projects are downloaded at a pinned commit when building. The Windows installer build compiles
this and puts the DLL next to the other OBS plugins.

## Trying it on Linux

With `libobs-dev`, `obs-plugins`, `libsimde-dev`, `libpng-dev` and `xvfb` installed:

    cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release && cmake --build build
    xvfb-run build/render build/vortexdq-camera-filters.so "$PWD/test/painting.jpg" \
      vortexdq_face_filter '{"effect": 2}' out.png

`test/painting.jpg` is Girl with a Pearl Earring by Johannes Vermeer (public domain).
