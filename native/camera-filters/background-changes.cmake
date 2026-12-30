# Our changes to the background removal, made to its source after the download. Each has to be found
# exactly once, so a new version of it can not silently lose one.
function(change file old new)
  file(READ "${file}" text)
  string(FIND "${text}" "${new}" done)
  if(NOT done EQUAL -1)
    return()
  endif()
  string(FIND "${text}" "${old}" first)
  string(FIND "${text}" "${old}" last REVERSE)
  if(first EQUAL -1 OR NOT first EQUAL last)
    message(FATAL_ERROR "This has to be in ${file} once:\n${old}")
  endif()
  string(REPLACE "${old}" "${new}" text "${text}")
  file(WRITE "${file}" "${text}")
endfunction()

set(SHADERS "${MPLS}/MPLSCompositorCodeHLSL.hpp")

# Soft edges: a pixel at the outline was either you or the background, and flickered between them
change("${SHADERS}" [==[float foregroundAt(float2 uv)
{
	return step(threshold, mask.Sample(linearSampler, uv).r);
}]==] [==[float foregroundAt(float2 uv)
{
	float edge = clamp(threshold, 0.05, 0.95);
	float soft = min(0.15, min(edge, 1.0 - edge));
	return smoothstep(edge - soft, edge + soft, mask.Sample(linearSampler, uv).r);
}]==])
change("${SHADERS}" [==[	float4 person = image.Sample(linearSampler, uv) * step(threshold, mask.Sample(linearSampler, uv).r);]==]
[==[	float edge = clamp(threshold, 0.05, 0.95);
	float soft = min(0.15, min(edge, 1.0 - edge));
	float4 person = image.Sample(linearSampler, uv) * smoothstep(edge - soft, edge + soft, mask.Sample(linearSampler, uv).r);]==])
change("${SHADERS}" [==[foreground += step(threshold, probability.Load(coords).r) * inside;]==]
[==[foreground += smoothstep(threshold - 0.08, threshold + 0.08, probability.Load(coords).r) * inside;]==])
change("${SHADERS}" [==[	float foreground = step(threshold, probability.Sample(linearSampler, v_in.uv).r);
	return float4(luma,]==] [==[	float foreground = smoothstep(threshold - 0.08, threshold + 0.08, probability.Sample(linearSampler, v_in.uv).r);
	return float4(luma,]==])

# A steady outline between frames
change("${MPLS}/MPLSPipeline.hpp" [==[    MPLSCompositor compositor_;
    const]==] [==[    MPLSCompositor compositor_;
    SteadyMask steady_;
    const]==])
change("${MPLS}/MPLSPipeline.hpp" [==[namespace BackgroundRemoval
{]==] [==[#include <steady-mask.hpp>

namespace BackgroundRemoval
{]==])
change("${MPLS}/MPLSPipeline.cpp" [==[MPLSOpsEffect::wrap(ops_.probability()));]==]
[==[MPLSOpsEffect::wrap(steady_.next(ops_.probability())));]==])
