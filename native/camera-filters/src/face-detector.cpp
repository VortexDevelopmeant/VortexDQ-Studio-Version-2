#include "face-detector.hpp"

#include <algorithm>
#include <facedetectcnn.h>

#ifdef _MSC_VER
#include <immintrin.h>
#include <intrin.h>
#endif

bool canDetectFaces()
{
#ifdef _MSC_VER
    int info[4];
    __cpuid(info, 0);
    if (info[0] < 7) return false;
    __cpuid(info, 1);
    const bool hasFma = info[2] & (1 << 12);
    const bool hasXsave = info[2] & (1 << 27);
    __cpuidex(info, 7, 0);
    const bool hasAvx2 = info[1] & (1 << 5);
    // The system has to save the wide registers too
    return hasFma && hasXsave && hasAvx2 && (_xgetbv(0) & 6) == 6;
#else
    return __builtin_cpu_supports("avx2") && __builtin_cpu_supports("fma");
#endif
}

std::vector<Face> detectFaces(const uint8_t *bgra, uint32_t width, uint32_t height, uint32_t stride)
{
    static thread_local std::vector<uint8_t> bgr;
    static thread_local std::vector<uint8_t> buffer(FACEDETECTION_RESULT_BUFFER_SIZE);

    bgr.resize(size_t(width) * height * 3);
    for (uint32_t y = 0; y < height; y++) {
        const uint8_t *from = bgra + size_t(y) * stride;
        uint8_t *to = bgr.data() + size_t(y) * width * 3;
        for (uint32_t x = 0; x < width; x++, from += 4, to += 3) {
            to[0] = from[0];
            to[1] = from[1];
            to[2] = from[2];
        }
    }

    const int *result = facedetect_cnn(buffer.data(), bgr.data(), int(width), int(height), int(width * 3));
    const int count = result ? std::min(*result, FACEDETECTION_RESULT_MAX_FACES) : 0;

    struct Found
    {
        int area;
        Face face;
    };
    std::vector<Found> found;
    for (int i = 0; i < count; i++) {
        // score, x, y, w, h, and then five points
        const short *f = reinterpret_cast<const short *>(result + 1) + i * FACEDETECTION_RESULT_STRIDE_SHORTS;
        if (f[0] < 60) continue;
        const auto point = [f](int n) { return Point{float(f[5 + n * 2]), float(f[6 + n * 2])}; };
        found.push_back({f[3] * f[4], {point(0), point(1), point(2), point(3), point(4)}});
    }
    std::sort(found.begin(), found.end(), [](const Found &a, const Found &b) { return a.area > b.area; });

    std::vector<Face> faces;
    for (const Found &f : found) faces.push_back(f.face);
    return faces;
}
