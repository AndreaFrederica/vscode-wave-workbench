// SPDX-License-Identifier: MPL-2.0
module vcs_fsdb_stop_tb;
  timeunit 1ns;
  timeprecision 1ns;
  int count = 0;
  int aux_count = 100;

  initial begin
    $fsdbDumpvars(0, count, "+fsdbfile+state.fsdb");
    $fsdbDumpvars(0, aux_count, "+fsdbfile+tagged.fsdb");
  end

  always begin
    #1 count++;
    aux_count += 2;
    $fsdbDumpflush;
    if (count == 9) $finish;
  end
endmodule
