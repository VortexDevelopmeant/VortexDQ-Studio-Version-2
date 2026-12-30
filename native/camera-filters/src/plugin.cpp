#include <obs-module.h>

#include <BackgroundRemoval/FilterContext.hpp>
#include <PluginGlobal/PluginVersion.hpp>
#include <PluginLocale/PluginLocale.hpp>

#include "face-filter.hpp"
#include "look-filter.hpp"
#include "voice-filter.hpp"

using namespace BackgroundRemoval;

OBS_DECLARE_MODULE()

MODULE_EXPORT const char *obs_module_name(void)
{
    return "VortexDQ camera filters";
}

MODULE_EXPORT const char *obs_module_description(void)
{
    return "Background removal and face filters for webcams and guests";
}

MODULE_EXPORT void obs_module_set_locale(const char *locale)
{
    PluginLocale::setCurrentLocaleName(locale ? locale : "");
}

MODULE_EXPORT void obs_module_free_locale(void)
{
    PluginLocale::setCurrentLocaleName("");
}

/** Shorter than the original's: Studio does not show nested groups, and there is no About window. */
static obs_properties_t *backgroundProperties(void *)
{
    obs_properties_t *p = obs_properties_create();
    obs_properties_add_bool(p, kBlurBgKey, "Blur the background instead of removing it");
    obs_properties_add_float_slider(p, kBlurBgFactorKey, "Blur strength", 0.0, 20.0, 0.1);
    obs_properties_add_bool(p, kReplaceBgKey, "Show a picture behind you");
    obs_properties_add_path(p, kBgImagePathKey, "Picture", OBS_PATH_FILE,
                            "Pictures (*.png *.jpg *.jpeg *.webp *.gif *.bmp)", nullptr);
    obs_property_t *edges =
        obs_properties_add_list(p, kMaskRefinementMethodKey, "Edges", OBS_COMBO_TYPE_LIST, OBS_COMBO_FORMAT_INT);
    obs_property_list_add_int(edges, "Sharp (follows hair and hands)", kMaskRefinementGuidedFilter);
    obs_property_list_add_int(edges, "Soft (calmer)", kMaskRefinementAverage);
    obs_properties_add_float_slider(p, kMaskThresholdKey, "Cut closer to you", 0.0, 1.0, 0.01);
    return p;
}

static void backgroundDefaults(obs_data_t *settings)
{
    getDefaults(settings);
    obs_data_set_default_int(settings, kMaskRefinementMethodKey, kMaskRefinementGuidedFilter);
    // Look for the person in every frame that changed. Saving on it makes hands and hair lag behind.
    obs_data_set_default_double(settings, kLoadBudgetKey, 1.0);
}

MODULE_EXPORT bool obs_module_load(void)
{
    obs_source_info background{};
    background.id = "vortexdq_background_removal";
    background.type = OBS_SOURCE_TYPE_FILTER;
    background.output_flags = OBS_SOURCE_VIDEO | OBS_SOURCE_SRGB;
    background.get_name = [](void *) { return "Background Removal"; };
    background.create = BackgroundRemoval::create;
    background.destroy = BackgroundRemoval::destroy;
    background.get_defaults = backgroundDefaults;
    background.get_properties = backgroundProperties;
    background.update = BackgroundRemoval::update;
    background.video_tick = BackgroundRemoval::videoTick;
    background.video_render = BackgroundRemoval::videoRender;
    obs_register_source(&background);

    registerFaceFilter();
    registerLookFilter();
    registerVoiceFilter();
    blog(LOG_INFO, "[vortexdq-camera-filters] loaded");
    return true;
}
