// SPDX-License-Identifier: MPL-2.0

#define _GNU_SOURCE
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <vpi_user.h>
#include "vcs_pli_execution.h"

typedef vpiHandle (*VpiPutValue)(vpiHandle, p_vpi_value, p_vpi_time, PLI_INT32);
static VpiPutValue simulator_put_value;
static pthread_once_t resolve_once = PTHREAD_ONCE_INIT;

static void resolve_simulator_put_value(void) {
    simulator_put_value = (VpiPutValue)dlsym(RTLD_NEXT, "vpi_put_value");
    if (!simulator_put_value) {
        fputs("Wave Workbench could not resolve the simulator's vpi_put_value\n", stderr);
        abort();
    }
}

/* Optional simv link input for writers already compiled as shared objects. */
vpiHandle vpi_put_value(vpiHandle object, p_vpi_value value,
                        p_vpi_time time, PLI_INT32 flags) {
    pthread_once(&resolve_once, resolve_simulator_put_value);
    vpiHandle result = simulator_put_value(object, value, time, flags);
    if ((flags & ~vpiReturnEvent) == vpiNoDelay && !vpi_chk_error(NULL)) {
        wave_workbench_vpi_external_write(object);
        wave_workbench_pli_sample_collections();
    }
    return result;
}
