// SPDX-License-Identifier: MPL-2.0

#include <svdpi.h>
#include <vpi_user.h>
#include "../../../native/vcs_pli_execution.h"

extern int update_remote_collection(int value);
extern int update_local_collection(int value);

int call_collection_export(int use_function) {
    const svScope previous_scope = svGetScope();
    const svScope exporter = svGetScopeFromName("vcs_collection_dpi_exports_tb.exporter");
    if (!exporter) return 1;
    svSetScope(exporter);
    if (use_function) {
        update_local_collection(211);
        update_local_collection(212);
    } else {
        update_remote_collection(111);
        update_remote_collection(112);
    }
    svSetScope(previous_scope);
    return 0;
}

int write_collection_with_vpi(void) {
    vpiHandle element = vpi_handle_by_name("vcs_collection_dpi_exports_tb.values[0]", NULL);
    if (!element) return 1;
    for (int next = 121; next <= 122; ++next) {
        s_vpi_value value = { .format = vpiIntVal, .value.integer = next };
        vpi_put_value(element, &value, NULL, vpiNoDelay);
        s_vpi_error_info error;
        if (vpi_chk_error(&error)) {
            vpi_free_object(element);
            return 1;
        }
#ifndef WAVE_TEST_UNINSTRUMENTED_VPI_WRITER
        wave_workbench_pli_sample_collections();
#endif
    }
    vpi_free_object(element);
    return 0;
}
