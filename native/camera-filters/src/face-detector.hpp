#pragma once

#include <cstdint>
#include <vector>

struct Point
{
    float x = 0;
    float y = 0;
};

/** Points are in pixels of the picture that was searched. Left and right as seen in the picture. */
struct Face
{
    Point leftEye, rightEye, nose, leftMouth, rightMouth;
};

/** Whether this processor can run the detector (nearly every PC since 2013) */
bool canDetectFaces();

/** Finds faces in a BGRA picture, the largest first */
std::vector<Face> detectFaces(const uint8_t *bgra, uint32_t width, uint32_t height, uint32_t stride);
