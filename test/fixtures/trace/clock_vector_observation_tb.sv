// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_vector_observation_tb;
  bit launch_clk, capture_clk, reset_n, choose_right, write_upper, upper_i;
  bit [3:0] left_i, right_i;
  logic [3:0] left_q;
  logic [0:3] right_q;
  logic upper_q;
  logic [7:4] capture_q, full_q;

  always #2 launch_clk = !launch_clk;
  always #5 capture_clk = !capture_clk;

  always_ff @(posedge launch_clk) begin
    left_q <= left_i;
    right_q <= right_i;
    upper_q <= upper_i;
  end

  always_ff @(posedge capture_clk) begin
    if (!reset_n) begin
      capture_q <= '0;
      full_q <= '0;
    end else begin
      if (write_upper) capture_q[7] <= upper_q;
      if (choose_right) begin
        capture_q[6:4] <= right_q[1:3];
        full_q <= right_q;
      end else begin
        capture_q[6:4] <= left_q[2:0];
        full_q <= left_q;
      end
    end
  end

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_vector_observation_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_vector_observation_tb);
`endif
    #6;
    reset_n = 1;
    left_i = 4'b1101;
    #11 choose_right = 1;
    #13 right_i = 4'b1101;
    #7 begin
      choose_right = 0;
      upper_i = 1;
      write_upper = 1;
    end
    #10 write_upper = 0;
    #13 $finish;
  end
endmodule
