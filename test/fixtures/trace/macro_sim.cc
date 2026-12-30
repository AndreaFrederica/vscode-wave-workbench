// SPDX-License-Identifier: MPL-2.0
#include "Vmacro_map_tb.h"
#include "verilator_execution.h"

int main(int argc, char** argv) {
    VerilatedContext context;
    context.threads(1);
    context.traceEverOn(true);
    context.commandArgs(argc, argv);
    Vmacro_map_tb dut(&context, "");
    while (!context.gotFinish()) {
        wave_workbench_begin_slot(context.time());
        dut.eval();
        if (!dut.eventsPending()) break;
        context.time(dut.nextTimeSlot());
    }
    dut.final();
    wave_workbench_finish_execution(context.time());
}
