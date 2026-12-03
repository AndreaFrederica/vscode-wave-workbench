// SPDX-License-Identifier: MPL-2.0

#include <stddef.h>
#include <vpi_user.h>

void write_q(void) {
    vpiHandle target = vpi_handle_by_name("vcs_external_vpi_tb.q", NULL);
    if (!target) return;
    s_vpi_value value = { .format = vpiBinStrVal, .value.str = "10100101" };
    vpi_put_value(target, &value, NULL, vpiNoDelay);
    vpi_free_object(target);
}
