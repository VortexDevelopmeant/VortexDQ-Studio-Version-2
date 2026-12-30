# The camera filters of VortexDQ Studio: an OBS plugin with Background Removal and Face Filters.
cmake_minimum_required(VERSION 3.24)
project(vortexdq-camera-filters LANGUAGES C CXX)
include(FetchContent)

# Both are pinned to a commit, so what is built can not change by itself.
FetchContent_Declare(background SOURCE_SUBDIR none GIT_SUBMODULES ""
  GIT_REPOSITORY https://github.com/royshil/obs-backgroundremoval.git
  GIT_TAG ca2293799c585c9e9df6b3f546d3923c5a3f9a28) # 2.1.0, GPL-3.0-or-later
FetchContent_Declare(yunet SOURCE_SUBDIR none
  GIT_REPOSITORY https://github.com/ShiqiYu/libfacedetection.git
  GIT_TAG 6e55db2de7f008c093048cc69384d98780a60cb4) # BSD-3-Clause
FetchContent_MakeAvailable(background yunet)

set(BGR "${background_SOURCE_DIR}/src")
set(MPLS "${BGR}/BackgroundRemoval/MediaPipeLandscapeShader")
include(background-changes.cmake)
file(GLOB BGR_LOCALES "${BGR}/PluginLocale/*.cpp")

add_library(vortexdq-camera-filters MODULE
  src/plugin.cpp
  src/face-filter.cpp
  src/face-detector.cpp
  src/look-filter.cpp
  src/voice-filter.cpp
  "${BGR}/BackgroundRemoval/BackgroundImage/BackgroundImage.cpp"
  "${BGR}/BackgroundRemoval/FilterContext.cpp"
  "${MPLS}/MPLSCompositor.cpp"
  "${MPLS}/MPLSNetwork.cpp"
  "${MPLS}/MPLSOpsEffect.cpp"
  "${MPLS}/MPLSPipeline.cpp"
  "${MPLS}/generated/MPLSWeights.generated.cpp"
  ${BGR_LOCALES})
target_compile_features(vortexdq-camera-filters PRIVATE cxx_std_20)
# Ours comes first: src/UI replaces the About window, which needs Qt, and Studio has no Qt
target_include_directories(vortexdq-camera-filters PRIVATE src "${BGR}")
target_compile_definitions(vortexdq-camera-filters PRIVATE
  PLUGIN_NAME="vortexdq-camera-filters" PLUGIN_VERSION="2.1.0")
set_target_properties(vortexdq-camera-filters PROPERTIES
  PREFIX "" C_VISIBILITY_PRESET hidden CXX_VISIBILITY_PRESET hidden)

# The face detector is the only part that needs AVX2. The filter checks the processor first.
file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/yunet/facedetection_export.h" "#define FACEDETECTION_EXPORT\n")
add_library(yunet STATIC
  "${yunet_SOURCE_DIR}/src/facedetectcnn.cpp"
  "${yunet_SOURCE_DIR}/src/facedetectcnn-data.cpp"
  "${yunet_SOURCE_DIR}/src/facedetectcnn-model.cpp")
target_include_directories(yunet PUBLIC "${CMAKE_CURRENT_BINARY_DIR}/yunet" "${yunet_SOURCE_DIR}/src")
target_compile_definitions(yunet PRIVATE _ENABLE_AVX2)
target_compile_features(yunet PUBLIC cxx_std_17)
set_target_properties(yunet PROPERTIES POSITION_INDEPENDENT_CODE ON)
target_link_libraries(vortexdq-camera-filters PRIVATE yunet)

if(MSVC)
  target_compile_options(yunet PRIVATE /arch:AVX2 /O2 /w)
  target_compile_options(vortexdq-camera-filters PRIVATE /utf-8 /Zc:preprocessor /permissive- /Zc:__cplusplus /W3)
  # No separate C++ runtime for people to install
  set_property(TARGET yunet vortexdq-camera-filters PROPERTY MSVC_RUNTIME_LIBRARY MultiThreaded)
  FetchContent_Declare(obs SOURCE_SUBDIR none
    URL https://github.com/obsproject/obs-studio/archive/refs/tags/30.2.3.tar.gz)
  FetchContent_MakeAvailable(obs)
  target_include_directories(vortexdq-camera-filters PRIVATE "${obs_SOURCE_DIR}/libobs")
  target_link_libraries(vortexdq-camera-filters PRIVATE
    "${background_SOURCE_DIR}/vendor/obs-deps/lib/x64-windows/obs.lib")
else()
  target_compile_options(yunet PRIVATE -mavx2 -mfma -O3 -w)
  find_package(libobs REQUIRED)
  target_link_libraries(vortexdq-camera-filters PRIVATE OBS::libobs)
  add_executable(render test/render.cpp)
  target_link_libraries(render PRIVATE OBS::libobs png X11)
endif()
