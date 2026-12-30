// SPDX-License-Identifier: MPL-2.0
module x_watch_limit_tb;
  logic [4095:0] data;
  for (genvar i = 0; i < 4096; ++i) begin : lane
    wire sample = data[i];
  end

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_watch_limit_tb, "+all");
    data = '0;
    #1 data[0] = 1;
    #1 data[63] = 1;
    #1 data[64] = 1;
    #1 data[255] = 1;
    #1 data[4095] = 1;
    #1 data[4095] = 0;
    #1 $finish;
  end
endmodule
