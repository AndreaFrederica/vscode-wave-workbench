// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <vpi_user.h>

#ifdef __cplusplus
extern "C" {
#endif

struct WaveWorkbenchPliStep {
    const char *statement;
    const char *operation;
    const char *value;
};

/* Record a successful C-side VPI write when the target is an execution watch. */
void wave_workbench_vpi_external_write(vpiHandle object);
void wave_workbench_vpi_external_schedule(vpiHandle object, p_vpi_value value,
                                          p_vpi_time delay, PLI_INT32 flags);

/* Call immediately before and after one synchronous write to the mapped signal. */
uint64_t wave_workbench_pli_evaluate(const char *site, const char *value,
                                     const char *operands,
                                     const struct WaveWorkbenchPliStep *steps,
                                     size_t count);
void wave_workbench_pli_complete(const char *site, uint64_t token, int succeeded);

/* Sample active VCS collection watches after a synchronous C-side write commits. */
void wave_workbench_pli_sample_collections(void);

#ifdef __cplusplus
}
#endif
