`timescale 1ns/100ps
module x_delta_switch_tb;
  logic en = 0, opposing = 0;
  wire q, first = 1'b1, second = 1'b1;
  assign q = opposing ? 1'b0 : 1'bz;
  tran first_path(q, first);
`ifdef WAVE_TEST_DELAYED_SWITCH
  tranif1 #(2, 0) second_path(q, second, en);
  localparam int PULSES = 1;
  initial if ($test$plusargs("cancel")) #12 en = 0;
`else
  tranif1 second_path(q, second, en);
  localparam int PULSES = 2;
`endif

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_delta_switch_tb, "+all");
    #4 opposing = 1;
    #6;
    if ($test$plusargs("cancel")) begin
      en = 1;
      #2;
    end else begin
      repeat (PULSES) begin
        en = 1;
        wait (second === 1'bx);
        en = 0;
        wait (second === 1'b1);
      end
    end
    #8 opposing = 0;
    #2 $finish;
  end
endmodule
