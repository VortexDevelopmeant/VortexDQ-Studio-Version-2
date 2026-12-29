#pragma once

// Takes the place of the original's About window, which needs Qt
namespace AboutDialogIntegration
{
[[nodiscard]] inline bool show()
{
    return false;
}
} // namespace AboutDialogIntegration
