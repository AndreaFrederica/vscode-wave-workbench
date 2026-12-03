// SPDX-License-Identifier: MPL-2.0

#include <vpi_user.h>
#include "../../../native/vcs_pli_execution.h"

extern void wave_workbench_register_vpi(void);

static PLI_INT32 external_write(PLI_BYTE8 *user) {
    (void)user;
    vpiHandle target = vpi_handle_by_name("vcs_external_vpi_tb.q", NULL);
    if (!target) return 1;
    s_vpi_value value = { .format = vpiBinStrVal, .value.str = "10100101" };
    vpi_put_value(target, &value, NULL, vpiNoDelay);
    wave_workbench_vpi_external_write(target);
    vpi_free_object(target);
    return 0;
}

void register_all(void) {
    wave_workbench_register_vpi();
    s_vpi_systf_data task = {
        .type = vpiSysTask,
        .tfname = "$external_write",
        .calltf = external_write,
    };
    vpi_register_systf(&task);
}

void (*vlog_startup_routines[])(void) = { register_all, 0 };
