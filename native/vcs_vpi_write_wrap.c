// SPDX-License-Identifier: MPL-2.0

#include <vpi_user.h>
#include "vcs_pli_execution.h"

/* Optional VCS link input for -Wl,--wrap=vpi_put_value. */
extern vpiHandle __real_vpi_put_value(vpiHandle object, p_vpi_value value,
                                     p_vpi_time time, PLI_INT32 flags);

vpiHandle __wrap_vpi_put_value(vpiHandle object, p_vpi_value value,
                              p_vpi_time time, PLI_INT32 flags) {
    vpiHandle result = __real_vpi_put_value(object, value, time, flags);
    if ((flags & ~vpiReturnEvent) == vpiNoDelay && !vpi_chk_error(NULL)) {
        wave_workbench_vpi_external_write(object);
        wave_workbench_pli_sample_collections();
    }
    return result;
}
